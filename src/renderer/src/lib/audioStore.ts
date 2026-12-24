import { takeTime } from '@shared/project'
import type { StoredAudio } from './audio'
import { store } from './db'

// Recordings live in IndexedDB: a take is megabytes, far too big for the song
// itself. Per take id: ":raw" is the untouched original, ":out" what you hear
// after tuning, ":score" the syllables of a generated vocal.

const audio = store<unknown>({ name: 'riff-vocals', version: 1, stores: ['audio'] }, 'audio')

export type AudioKind = 'raw' | 'out'

export const putAudio = (id: string, kind: AudioKind, a: StoredAudio) => audio.put(`${id}:${kind}`, a)

export async function getAudio(id: string, kind: AudioKind): Promise<StoredAudio | null> {
  const v = (await audio.get(`${id}:${kind}`)) as (Partial<StoredAudio> & { data?: Float32Array }) | null
  if (!v?.sampleRate) return null
  // Takes from before stereo was a thing.
  if (v.data) return { sampleRate: v.sampleRate, channels: [v.data] }
  return v.channels?.length ? { sampleRate: v.sampleRate, channels: v.channels } : null
}

export const putExtra = (id: string, name: string, value: unknown) => audio.put(`${id}:${name}`, value)
export const getExtra = async <T>(id: string, name: string) => (await audio.get(`${id}:${name}`)) as T | null

/** Give a copied song its own recordings. */
export async function copyAudio(from: string, to: string) {
  for (const key of ['raw', 'out', 'score']) {
    const v = await audio.get(`${from}:${key}`)
    if (v) await audio.put(`${to}:${key}`, v)
  }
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
