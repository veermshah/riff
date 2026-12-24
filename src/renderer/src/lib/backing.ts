import { layout, stepSeconds, totalSteps, type Lane, type Project } from '@shared/project'
import { STEPS_PER_BAR } from '@shared/song'
import { isMelodyPart } from '@shared/vocals/tune'
import type { Fit, FitJob } from '@shared/dsp/fit'
import { fromBuffer, type StoredAudio } from './audio'
import { renderProject } from './render'
import { encodeWav } from './wav'

/** What ACE-Step works in. */
export const MODEL_RATE = 48000
/** Its shortest song. */
const SHORTEST = 10

const loudest = (a: StoredAudio) => {
  let m = 0
  for (const c of a.channels) for (const v of c) if (Math.abs(v) > m) m = Math.abs(v)
  return m
}

/**
 * Riff's own band playing the whole song, without the tune you are going to
 * sing. Null when there is nothing to hear. Two bars at a time, and bars that
 * repeat only once: a long song in one go takes many times longer.
 */
export async function songGuide(p: Project): Promise<StoredAudio | null> {
  const stepSec = stepSeconds(p.bpm)
  const band: Project = { ...p, bandMuted: false, lanes: [], parts: p.parts.filter((x) => !isMelodyPart(x)) }
  const seconds = Math.max(totalSteps(p) * stepSec + 2, SHORTEST)
  const out: StoredAudio = { sampleRate: MODEL_RATE, channels: [0, 1].map(() => new Float32Array(Math.round(seconds * MODEL_RATE))) }
  const done = new Map<string, StoredAudio>()
  for (const { section, from, to } of layout(band)) {
    for (let a = from; a < to; a += 2 * STEPS_PER_BAR) {
      const starts = a - from
      const notes = Object.entries(section.notes).map(([id, list]) => [id, list.filter((n) => n.start >= starts && n.start < starts + 2 * STEPS_PER_BAR).map((n) => ({ ...n, start: n.start - starts }))] as const)
      const longest = Math.max(0, ...notes.flatMap(([, list]) => list.map((n) => n.length)))
      const key = JSON.stringify([notes, Math.min(to - a, 2 * STEPS_PER_BAR)])
      const piece = done.get(key) ?? await renderProject(band, new Map(), {
        range: [a, Math.min(to, a + 2 * STEPS_PER_BAR)], sampleRate: MODEL_RATE, tail: Math.min(10, longest * stepSec + 1), dry: true
      })
      done.set(key, piece)
      const at = Math.round(a * stepSec * MODEL_RATE)
      out.channels.forEach((c, i) => {
        const x = piece.channels[i] ?? piece.channels[0]
        for (let j = 0, n = Math.min(x.length, c.length - at); j < n; j++) c[at + j] += x[j]
      })
    }
  }
  return loudest(out) > 0.005 ? out : null
}

/** Your singing on its own, dry. Your own takes if there are any, otherwise the computer voice. */
export async function voiceOnly(p: Project, buffers: ReadonlyMap<string, AudioBuffer>): Promise<StoredAudio | null> {
  const lanes = p.lanes.filter((l) => l.kind === 'vocal' && !l.muted && l.clips.length)
  const own = lanes.filter((l) => l.clips.some((c) => l.takes.find((t) => t.id === c.take)?.kind === 'recorded'))
  const tail = Math.max(2, SHORTEST - totalSteps(p) * stepSeconds(p.bpm))
  const audio = await renderProject({ ...p, parts: [], lanes: own.length ? own : lanes }, buffers, { sampleRate: MODEL_RATE, tail, dry: true })
  return loudest(audio) > 0.005 ? audio : null
}

/** What a track plays between two steps, untouched by the mixer. */
export async function laneAudio(p: Project, lane: Lane, buffers: ReadonlyMap<string, AudioBuffer>, [from, to]: [number, number]): Promise<StoredAudio> {
  const stepSec = stepSeconds(p.bpm)
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.round((to - from) * stepSec * MODEL_RATE)), MODEL_RATE)
  for (const c of lane.clips) {
    const buffer = buffers.get(c.take)
    const start = Math.max(from, c.start)
    const stop = Math.min(to, c.start + c.length / stepSec)
    if (!buffer || stop <= start) continue
    const src = new AudioBufferSourceNode(ctx, { buffer })
    src.connect(ctx.destination)
    src.start((start - from) * stepSec, c.offset + (start - c.start) * stepSec, (stop - start) * stepSec)
  }
  return fromBuffer(await ctx.startRendering())
}

/** As a WAV file that doesn't clip. */
export function wavFor(a: StoredAudio): Uint8Array {
  const top = loudest(a)
  return encodeWav(top > 0.89 ? a.channels.map((c) => c.map((v) => (v * 0.89) / top)) : a.channels, a.sampleRate)
}

export async function decodeMusic(bytes: Uint8Array): Promise<StoredAudio> {
  try {
    return fromBuffer(await new OfflineAudioContext(2, 1, MODEL_RATE).decodeAudioData(new Uint8Array(bytes).buffer))
  } catch {
    throw new Error('What came back is not sound Riff can read. Try again.')
  }
}

/** Put music on the song's beat, in a worker. */
export function fitMusic(job: FitJob): Promise<Fit> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./backingWorker.ts', import.meta.url), { type: 'module' })
    const end = () => worker.terminate()
    worker.onmessage = (e: MessageEvent<{ ok: true; fit: Fit } | { ok: false; error: string }>) => {
      end()
      if (e.data.ok) resolve(e.data.fit)
      else reject(new Error(e.data.error))
    }
    worker.onerror = () => {
      end()
      reject(new Error('The music arrived, but Riff could not line it up. Try again.'))
    }
    worker.postMessage(job)
  })
}
