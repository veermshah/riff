// The guide voices, away from the page: the speech model, the dictionary, and
// everything that turns their speech into singing.
import * as ort from 'onnxruntime-web/wasm'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import { gunzipSync } from 'fflate'
import type { VoiceId } from '@shared/song'
import { CAST } from '@shared/vocals/cast'
import { scoreOf, type GuideLine } from '@shared/vocals/guide'
import { FILES, MODEL, NAMES, planner, speaker, styleFor } from '@shared/vocals/kokoro'
import { Pronouncer } from '@shared/vocals/pronounce'
import { VOICE_PRESETS, renderSinging, type SungNote } from '@shared/vocals/sing'
import { VOICE_RATE, breaths, singPhrase, type ScoreSyllable, type Speaker } from '@shared/vocals/singer'
import wordsUrl from '../assets/words.bin?url'
import { DownloadError, arrived, fetchFile, read, type Trouble } from './voiceStore'

export type SingJob =
  | { id: number; type: 'fetch' }
  /** Times are seconds from the start of the line. */
  | { id: number; type: 'line'; line: GuideLine; voice: VoiceId; shift: number; synthetic: boolean }
  /** Stop a download. */
  | { id: number; type: 'stop' }

export type SingReply =
  | { id: number; bytes: number }
  | { id: number; ok: true; audio?: Float32Array; from?: number }
  | { id: number; ok: false; error: string; why?: Trouble | 'stopped' }

const say = (m: SingReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer)

// One thread: more need response headers that would break other parts of the app.
ort.env.wasm.numThreads = 1
ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href }

const once = <T>(make: () => Promise<T>) => {
  let kept: Promise<T> | null = null
  return () => (kept ??= make().catch((err) => { kept = null; throw err }))
}

const dictionary = once(async () => {
  const res = await fetch(new URL(wordsUrl, self.location.href))
  let bytes = new Uint8Array(await res.arrayBuffer())
  // Some servers unpack it on the way.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes) as Uint8Array<ArrayBuffer>
  return new Pronouncer(new TextDecoder('latin1').decode(bytes))
})

const model = once(async (): Promise<Speaker> => {
  const bytes = await read(MODEL)
  if (!bytes) throw new Error('The voices have not been downloaded yet.')
  const open = (b: Uint8Array) => ort.InferenceSession.create(b, { executionProviders: ['wasm'] })
  const plans = await open(planner(bytes))
  const speaks = await open(speaker(bytes))
  const row = (x: ArrayLike<number>) => new ort.Tensor('float32', Float32Array.from(x), [1, x.length])
  const about = (ids: number[], style: Float32Array) => ({
    [NAMES.ids]: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]), [NAMES.style]: row(styleFor(style, ids.length))
  })
  const numbers = (t: ort.Tensor) => new Float32Array(t.data as Float32Array)
  return {
    async plan(ids, style, speed, steps) {
      const r = await plans.run({ ...about(ids, style), [NAMES.speed]: new ort.Tensor('float32', [speed], [1]), [NAMES.steps]: row(steps ?? ids.map(() => 1)) })
      return { durations: numbers(r[NAMES.natural]), f0: numbers(r[NAMES.f0]), energy: numbers(r[NAMES.energy]) }
    },
    async speak(ids, style, steps, f0, energy) {
      const r = await speaks.run({ ...about(ids, style), [NAMES.steps]: row(steps), [NAMES.f0]: row(f0), [NAMES.energy]: row(energy) })
      return numbers(r[NAMES.sound])
    }
  }
})

const styles = new Map<string, Float32Array>()
async function styleOf(voice: VoiceId) {
  const { file } = CAST[voice]
  let s = styles.get(file.name)
  if (!s) {
    const bytes = await read(file)
    if (!bytes) throw new Error('The voices have not been downloaded yet.')
    styles.set(file.name, (s = new Float32Array(bytes.buffer)))
  }
  return s
}

/** The synthesizer from before the voices were real. */
function synthetic(score: ScoreSyllable[], voice: VoiceId): Float32Array {
  const notes = score.flatMap((s) => s.notes.map((n, i): SungNote => ({ midi: n.midi, start: n.from + 0.3, dur: n.to - n.from, velocity: 0.8, phonemes: i ? [] : s.phonemes })))
  return renderSinging(notes, VOICE_RATE, VOICE_PRESETS[voice])
}

async function sing({ line, voice, shift, synthetic: old }: Extract<SingJob, { type: 'line' }>): Promise<{ from: number; audio: Float32Array }> {
  const score = scoreOf(line, await dictionary())
  if (!score.length) return { from: 0, audio: new Float32Array(1) }
  if (old) return { from: -0.3, audio: synthetic(score, voice) }
  const { vibrato, robot } = CAST[voice]
  const [speaker, style] = [await model(), await styleOf(voice)]
  const parts = []
  for (const phrase of breaths(score)) parts.push(await singPhrase(speaker, phrase, { style, shift, vibrato, robot }))
  const from = Math.min(...parts.map((p) => p.from))
  const audio = new Float32Array(Math.ceil(Math.max(...parts.map((p) => p.from - from + p.audio.length / VOICE_RATE)) * VOICE_RATE) + 1)
  for (const p of parts) {
    const at = Math.round((p.from - from) * VOICE_RATE)
    p.audio.forEach((v, i) => { audio[at + i] += v })
  }
  return { from, audio }
}

let stopper: AbortController | null = null

async function fetchAll(id: number) {
  stopper = new AbortController()
  const { signal } = stopper
  const here = await Promise.all(FILES.map(arrived))
  let told = 0
  for (const [i, f] of FILES.entries()) {
    await fetchFile(f, (bytes) => {
      here[i] = bytes
      if (performance.now() - told < 100) return
      told = performance.now()
      say({ id, bytes: here.reduce((a, b) => a + b, 0) })
    }, signal)
  }
  say({ id, ok: true })
}

// One thing at a time; the model can't do two.
let line: Promise<unknown> = Promise.resolve()
self.onmessage = ({ data: job }: MessageEvent<SingJob>) => {
  if (job.type === 'stop') return void stopper?.abort()
  line = line.then(async () => {
    try {
      if (job.type === 'fetch') return await fetchAll(job.id)
      const { from, audio } = await sing(job)
      say({ id: job.id, ok: true, audio, from }, [audio.buffer])
    } catch (err) {
      const stopped = job.type === 'fetch' && !!stopper?.signal.aborted
      say({ id: job.id, ok: false, error: err instanceof Error ? err.message : String(err), why: stopped ? 'stopped' : err instanceof DownloadError ? err.why : undefined })
    }
  })
}
