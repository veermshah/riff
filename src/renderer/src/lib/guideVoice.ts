import type { VoiceId } from '@shared/song'
import { CAST, octaveFor } from '@shared/vocals/cast'
import type { GuideLine } from '@shared/vocals/guide'
import { DOWNLOAD_SIZE, FILES } from '@shared/vocals/kokoro'
import { VOICE_RATE } from '@shared/vocals/singer'
import type { StoredAudio } from './audio'
import type { SingJob, SingReply } from './singWorker'
import { arrived, has, remove } from './voiceStore'

// The page's side of the guide voices: one worker that is only there while
// somebody sings, and the lines that have been sung already.

/** Stopped by the musician; nothing to report. */
export class Stopped extends Error {}

type Done = Extract<SingReply, { ok: true }>
let worker: Worker | null = null
let idle = 0
let nextId = 1
const waiting = new Map<number, { resolve: (r: Done) => void; reject: (e: Error) => void; onBytes?: (n: number) => void }>()

function getWorker(): Worker {
  window.clearTimeout(idle)
  if (worker) return worker
  const w = new Worker(new URL('./singWorker.ts', import.meta.url), { type: 'module' })
  w.onmessage = ({ data }: MessageEvent<SingReply>) => {
    const job = waiting.get(data.id)
    if (!job) return
    if ('bytes' in data) return job.onBytes?.(data.bytes)
    waiting.delete(data.id)
    if (data.ok) job.resolve(data)
    else job.reject(data.why === 'stopped' ? new Stopped() : new Error(data.error))
    rest()
  }
  w.onerror = (e) => {
    e.preventDefault()
    dismiss('The voice could not be started on this computer.')
  }
  return (worker = w)
}

function dismiss(why: string) {
  worker?.terminate()
  worker = null
  for (const job of waiting.values()) job.reject(new Error(why))
  waiting.clear()
}

/** The model holds a few hundred megabytes of memory. Give them back after a while. */
function rest() {
  window.clearTimeout(idle)
  if (!waiting.size) idle = window.setTimeout(() => dismiss(''), 3 * 60 * 1000)
}

type Unsent = SingJob extends infer J ? (J extends SingJob ? Omit<J, 'id'> : never) : never
function ask(job: Unsent, onBytes?: (n: number) => void): Promise<Done> {
  const id = nextId++
  return new Promise((resolve, reject) => {
    const w = getWorker()
    waiting.set(id, { resolve, reject, onBytes })
    w.postMessage({ ...job, id })
  })
}

// -- The download -------------------------------------------------------------

export const voicesReady = async () => (await Promise.all(FILES.map(has))).every(Boolean)
/** Share of the download that is here, 0..1. */
export const voicesArrived = async () => (await Promise.all(FILES.map(arrived))).reduce((a, b) => a + b, 0) / DOWNLOAD_SIZE

export async function downloadVoices(onBytes: (bytes: number) => void, signal: AbortSignal) {
  // Ask the browser not to clear it when space runs low.
  void navigator.storage?.persist?.().catch(() => {})
  const stop = () => worker?.postMessage({ id: 0, type: 'stop' } satisfies SingJob)
  signal.addEventListener('abort', stop, { once: true })
  try {
    await ask({ type: 'fetch' }, onBytes)
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

export async function removeVoices() {
  dismiss('The voices were removed.')
  for (const f of FILES) await remove(f)
}

// -- Singing ------------------------------------------------------------------

interface Sung {
  from: number
  audio: Float32Array
}
/** Lines sung before, newest last. A chorus that returns, or a song with one line changed, only needs what is new. */
const sung = new Map<string, Sung>()
const KEEP = 120

/** A line on its own clock, so that it is the same line wherever it comes. */
function onItsOwn(line: GuideLine): { at: number; line: GuideLine } {
  const at = line[0].syllables[0][0].from
  const t = (x: number) => Math.round((x - at) * 1e4) / 1e4
  return { at, line: line.map((w) => ({ text: w.text, syllables: w.syllables.map((s) => s.map((n) => ({ midi: n.midi, from: t(n.from), to: t(n.to) }))) })) }
}

export interface SungSong {
  audio: StoredAudio
  /** Seconds into the song where the audio begins. */
  from: number
}

/** Sing every line. `onProgress` gets how many are done, of how many, and the seconds left once that can be told. */
export async function singLines(lines: GuideLine[], voice: VoiceId, opts: { synthetic?: boolean; signal: AbortSignal; onProgress: (done: number, all: number, left: number | null) => void }): Promise<SungSong> {
  const shift = octaveFor(lines, voice)
  const todo = lines.map((l) => {
    const own = onItsOwn(l)
    return { ...own, key: JSON.stringify([opts.synthetic ? 'old' : 'kokoro', voice, shift, own.line]) }
  })
  const fresh = [...new Map(todo.filter((x) => !sung.has(x.key)).map((x) => [x.key, x])).values()]
  const length = (l: GuideLine) => l[l.length - 1].syllables.at(-1)!.at(-1)!.to
  const work = fresh.reduce((n, x) => n + length(x.line), 0)
  const since = performance.now()
  let worked = 0
  for (const [i, x] of fresh.entries()) {
    opts.onProgress(i, fresh.length, worked ? ((performance.now() - since) / 1000) * (work / worked - 1) : null)
    const { audio, from } = await ask({ type: 'line', line: x.line, voice, shift, synthetic: !!opts.synthetic })
    sung.set(x.key, { audio: audio!, from: from! })
    if (opts.signal.aborted) throw new Stopped()
    worked += length(x.line)
  }
  const parts = todo.map((x) => ({ ...sung.get(x.key)!, at: x.at }))
  for (const key of [...sung.keys()].slice(0, Math.max(0, sung.size - KEEP))) sung.delete(key)

  const from = Math.max(0, Math.min(...parts.map((p) => p.at + p.from)))
  const out = new Float32Array(Math.ceil((Math.max(...parts.map((p) => p.at + p.from + p.audio.length / VOICE_RATE)) - from) * VOICE_RATE) + 1)
  for (const p of parts) {
    const o = Math.round((p.at + p.from - from) * VOICE_RATE)
    p.audio.forEach((v, i) => { if (o + i >= 0) out[o + i] += v })
  }
  const top = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  if (top > 0) for (let i = 0; i < out.length; i++) out[i] *= 0.7 / top
  return { audio: { sampleRate: VOICE_RATE, channels: [out] }, from }
}

export const voiceName = (v: VoiceId) => CAST[v].name
