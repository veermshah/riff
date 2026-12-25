import type { Chunk } from './mic'
import type { StoredAudio } from './audio'
import { store } from './db'

// A recording in progress. Every second of it goes to disk as it is sung, so
// a crash or a closed laptop costs a moment at most.

export interface Draft {
  id: string
  song: string
  title: string
  /** Lane it was being recorded on, if it existed. */
  lane?: string
  sampleRate: number
  /** Steps on the timeline of the first stored sample. */
  start: number
  /** Audio-clock frame of the first stored sample. */
  frame: number
  /** What of it was meant to be heard, steps. */
  range: [number, number]
}

const DB = { name: 'riff-recording', version: 1, stores: ['drafts', 'pieces'] }
const drafts = store<Draft>(DB, 'drafts')
const pieces = store<Float32Array>(DB, 'pieces')

const pieceKey = (id: string, n: number) => `${id}:${String(n).padStart(6, '0')}`

/** Chunks of audio that can be cut out by time. Stretches that never arrived stay silent. */
export class Tape {
  private chunks: Chunk[] = []

  add(c: Chunk) {
    this.chunks.push(c)
  }

  get end() {
    const c = this.chunks.at(-1)
    return c ? c.frame + c.data.length : 0
  }

  slice(from: number, to: number): Float32Array {
    const out = new Float32Array(Math.max(0, to - from))
    for (const c of this.chunks) {
      const a = Math.max(from, c.frame)
      const b = Math.min(to, c.frame + c.data.length)
      if (b > a) out.set(c.data.subarray(a - c.frame, b - c.frame), a - from)
    }
    return out
  }
}

export class TakeWriter {
  private pending: Float32Array[] = []
  private size = 0
  private n = 0
  private writing: Promise<unknown>
  /** Frame the next sample belongs to. */
  private at: number

  constructor(private draft: Draft) {
    this.at = draft.frame
    this.writing = drafts.put(draft.id, draft)
  }

  add(c: Chunk) {
    // Only what belongs to the take, with silence for what never arrived, so everything keeps its place.
    const skip = Math.max(0, this.at - c.frame)
    if (skip >= c.data.length) return
    const missing = Math.max(0, c.frame - this.at)
    if (missing) this.pending.push(new Float32Array(missing))
    this.pending.push(skip ? c.data.slice(skip) : c.data)
    this.size += missing + c.data.length - skip
    this.at = c.frame + c.data.length
    if (this.size >= this.draft.sampleRate) this.flush()
  }

  private flush() {
    const all = join(this.pending)
    const key = pieceKey(this.draft.id, this.n++)
    this.pending = []
    this.size = 0
    this.writing = this.writing.then(() => pieces.put(key, all))
  }

  /** The take is stored properly now, so the copy can go. */
  async finish() {
    await this.writing
    await forget(this.draft.id)
  }
}

const join = (parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

async function forget(id: string) {
  await drafts.delete(id)
  for (const k of await pieces.keys()) if (k.startsWith(`${id}:`)) await pieces.delete(k)
}

/** A recording of this song that was cut off, put back together. */
export async function recoverDraft(song: string): Promise<{ draft: Draft; audio: StoredAudio; done: () => Promise<void> } | null> {
  for (const draft of await drafts.all()) {
    if (draft.song !== song) continue
    const parts: Float32Array[] = []
    for (const k of (await pieces.keys()).filter((k) => k.startsWith(`${draft.id}:`)).sort()) {
      const p = await pieces.get(k)
      if (p) parts.push(p)
    }
    const data = join(parts)
    if (data.length < draft.sampleRate * 2) {
      await forget(draft.id)
      continue
    }
    return { draft, audio: { sampleRate: draft.sampleRate, channels: [data] }, done: () => forget(draft.id) }
  }
  return null
}
