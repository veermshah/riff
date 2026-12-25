import { takeTime } from '@shared/project'
import type { StoredAudio } from './audio'
import { store } from './db'

// Recordings live in IndexedDB: a take is megabytes, far too big for the song
// itself. Per take id: ":raw" is the untouched original, ":out" what you hear
// after tuning, ":score" the syllables of a generated vocal.

const audio = store<unknown>({ name: 'riff-vocals', version: 1, stores: ['audio'] }, 'audio')

export type AudioKind = 'raw' | 'out'

// What didn't fit on this computer stays in memory, so it can still be heard,
// saved to a file, or stored once there is room.
const held = new Map<string, StoredAudio>()
const watchers = new Set<() => void>()

const holding = (key: string, a: StoredAudio | null) => {
  if (a) held.set(key, a)
  else if (!held.delete(key)) return
  for (const w of watchers) w()
}

/** Resolves to whether the sound is really on disk. If not it is held in memory. */
export async function putAudio(id: string, kind: AudioKind, a: StoredAudio): Promise<boolean> {
  const ok = await audio.put(`${id}:${kind}`, a)
  holding(`${id}:${kind}`, ok ? null : a)
  return ok
}

/** Whether a take exists only in memory. */
export const isHeld = (id: string) => held.has(`${id}:raw`) || held.has(`${id}:out`)
export const onHeld = (cb: () => void) => {
  watchers.add(cb)
  return () => { watchers.delete(cb) }
}

/** Try again to store what didn't fit before. */
export async function storeHeld(): Promise<boolean> {
  for (const [key, a] of held) if (await audio.put(key, a)) holding(key, null)
  return held.size === 0
}

export async function getAudio(id: string, kind: AudioKind): Promise<StoredAudio | null> {
  const waiting = held.get(`${id}:${kind}`)
  if (waiting) return waiting
  const v = (await audio.get(`${id}:${kind}`)) as (Partial<StoredAudio> & { data?: Float32Array }) | null
  if (!v?.sampleRate) return null
  // Takes from before stereo was a thing.
  if (v.data) return { sampleRate: v.sampleRate, channels: [v.data] }
  return v.channels?.length ? { sampleRate: v.sampleRate, channels: v.channels } : null
}

/** Every take whose sound is on this computer. */
export const storedTakes = async (): Promise<Set<string>> =>
  new Set([...(await audio.keys()), ...held.keys()].flatMap((key) => (/:(raw|out)$/.test(key) ? [key.replace(/:\w+$/, '')] : [])))

export const putExtra = (id: string, name: string, value: unknown) => audio.put(`${id}:${name}`, value)
export const getExtra = async <T>(id: string, name: string) => (await audio.get(`${id}:${name}`)) as T | null

/** Give a copied song its own recordings. */
export async function copyAudio(from: string, to: string) {
  for (const kind of ['raw', 'out'] as const) {
    const a = await getAudio(from, kind)
    if (a) await putAudio(to, kind, a)
  }
  const score = await getExtra(from, 'score')
  if (score) await putExtra(to, 'score', score)
}

const DAY = 24 * 60 * 60 * 1000

/** Drop audio of takes no song uses any more. Anything recorded in the last day is left alone. */
export async function pruneAudio(keepIds: Iterable<string>) {
  const keep = new Set(keepIds)
  for (const key of await audio.keys()) {
    const id = key.split(':')[0]
    if (!keep.has(id) && Date.now() - takeTime(id) > DAY) await audio.delete(key)
  }
}
