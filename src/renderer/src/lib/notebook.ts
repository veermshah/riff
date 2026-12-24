import { normalizeNote, type IdeaNote, type NoteText } from '@shared/notes'
import type { SongIdea } from '@shared/planner'
import type { StoredAudio } from './audio'
import { store } from './db'

// The notebook lives next to the songs, not inside them. Voice memos have a
// place of their own: tidying up recordings must never touch them.

const notes = store<IdeaNote>({ name: 'riff-library', version: 1, stores: ['songs', 'notes', 'meta'] }, 'notes')
const memos = store<{ sampleRate: number; pcm: Int16Array }>({ name: 'riff-memos', version: 1, stores: ['audio'] }, 'audio')

const listeners = new Set<() => void>()

/** Called after any note was saved or deleted, by whichever part of the app. */
export function onNotes(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}
const changed = () => listeners.forEach((l) => l())

/** All notes, newest first. */
export const listNotes = async (): Promise<IdeaNote[]> =>
  (await notes.all()).map(normalizeNote).filter((n): n is IdeaNote => !!n).sort((a, b) => b.createdAt - a.createdAt)

export const loadNote = async (id: string) => normalizeNote(await notes.get(id))

/** Resolves to whether it is really stored. */
export async function saveNotes(list: IdeaNote[]): Promise<boolean> {
  const ok = await Promise.all(list.map((n) => notes.put(n.id, n)))
  changed()
  return ok.every(Boolean)
}
export const saveNote = (n: IdeaNote) => saveNotes([n])

export async function deleteNotes(ids: string[]) {
  await Promise.all(ids.flatMap((id) => [notes.delete(id), memos.delete(id)]))
  changed()
}

/** The words behind a song's plan, for the AI. Notes deleted since are simply missing. */
export async function notesOf(idea: SongIdea | undefined): Promise<NoteText[]> {
  const found = await Promise.all((idea?.notes ?? []).map(loadNote))
  return found.flatMap((n) => (n?.text.trim() ? [{ id: n.id, text: n.text }] : []))
}

/** Remember which song grew from these notes. */
export async function linkNotes(ids: string[], song: string) {
  const found = (await Promise.all(ids.map(loadNote))).filter((n): n is IdeaNote => !!n && !n.songs?.includes(song))
  if (found.length) await saveNotes(found.map((n) => ({ ...n, songs: [...(n.songs ?? []), song], updatedAt: Date.now() })))
}

/** Memos are kept as 16-bit mono, a quarter of the size of a recording. */
export function putMemo(id: string, a: StoredAudio): Promise<boolean> {
  const pcm = new Int16Array(a.channels[0].length)
  for (let i = 0; i < pcm.length; i++) {
    let v = 0
    for (const c of a.channels) v += c[i] / a.channels.length
    pcm[i] = Math.max(-1, Math.min(1, v)) * 32767
  }
  return memos.put(id, { sampleRate: a.sampleRate, pcm })
}

export async function getMemo(id: string): Promise<StoredAudio | null> {
  const m = await memos.get(id)
  return m?.pcm ? { sampleRate: m.sampleRate, channels: [Float32Array.from(m.pcm, (v) => v / 32767)] } : null
}
