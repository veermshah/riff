import { NO_PEOPLE, normalizePeople, type People } from '@shared/release'
import { store } from './db'

// What belongs to a release but not in the song itself: the cover, which is
// large, and legal names, which must never travel with a synced or shared song.

const DB = { name: 'riff-release', version: 1, stores: ['covers', 'people'] }

export interface SavedCover {
  /** The finished 3000 x 3000 JPG. */
  file: Blob
  /** The person's photo, when they used one. */
  photo: Blob | null
  /** How it was made; read back by the cover maker. */
  design: unknown
  /** The words that were printed on it. */
  title: string
  artist: string
}

export const covers = store<SavedCover>(DB, 'covers')
const people = store<People>(DB, 'people')
const LAST = 'last'

export const loadPeople = async (song: string): Promise<People> => normalizePeople((await people.get(song)) ?? NO_PEOPLE)
/** The names used most recently, for the next song. */
export const lastPeople = async (): Promise<People | null> => {
  const p = await people.get(LAST)
  return p ? normalizePeople(p) : null
}
/** The song is gone, so its cover and the names in it go too. */
export const forgetRelease = (song: string) => Promise.all([covers.delete(song), people.delete(song)])
/** Whether there is a cover, or any name, for this song. */
export async function hasRelease(song: string): Promise<boolean> {
  const p = await loadPeople(song)
  return !!(await covers.get(song)) || !!p.owner.trim() || p.producers.length > 0 || p.writers.some((w) => w.name.trim())
}
/** For a copy of the song. */
export async function copyRelease(from: string, to: string) {
  const [cover, names] = [await covers.get(from), await people.get(from)]
  if (cover) await covers.put(to, cover)
  if (names) await people.put(to, names)
}
export const forgetLastPeople = () => people.delete(LAST)
export async function savePeople(song: string, p: People): Promise<boolean> {
  const ok = await people.put(song, p)
  if (p.owner.trim() || p.writers.some((w) => w.name.trim())) void people.put(LAST, p)
  return ok
}
