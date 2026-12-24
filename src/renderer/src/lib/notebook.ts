import { normalizeNote, type IdeaNote, type NoteText } from '@shared/notes'
import type { SongIdea } from '@shared/planner'
import type { StoredAudio } from './audio'
import { store } from './db'
import { rememberDeleted } from './syncStore'

// The notebook lives next to the songs, not inside them. Voice memos have a
// place of their own: tidying up recordings must never touch them.

const notes = store<IdeaNote>({ name: 'riff-library', version: 1, stores: ['songs', 'notes', 'meta'] }, 'notes')
const memos = store<{ sampleRate: number; pcm: Int16Array }>({ name: 'riff-memos', version: 1, stores: ['audio'] }, 'audio')

const listeners = new Set<(ids: string[], synced: boolean) => void>()

/** Called after any note was saved or deleted, by whichever part of the app, or (`synced`) brought up to date from the account. */
export function onNotes(cb: (ids: string[], synced: boolean) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}
const changed = (ids: string[], synced = false) => listeners.forEach((l) => l(ids, synced))

/** All notes, newest first. */
export const listNotes = async (): Promise<IdeaNote[]> =>
  (await notes.all()).map(normalizeNote).filter((n): n is IdeaNote => !!n).sort((a, b) => b.createdAt - a.createdAt)

export const loadNote = async (id: string) => normalizeNote(await notes.get(id))

/** Resolves to whether it is really stored. */
export async function saveNotes(list: IdeaNote[]): Promise<boolean> {
  const ok = await Promise.all(list.map((n) => notes.put(n.id, n)))
  changed(list.map((n) => n.id))
  return ok.every(Boolean)
}
export const saveNote = (n: IdeaNote) => saveNotes([n])

export async function deleteNotes(ids: string[]) {
  // Written down first, so other computers hear that this was on purpose.
  await Promise.all(ids.map((id) => rememberDeleted('notes', id)))
  await Promise.all(ids.flatMap((id) => [notes.delete(id), memos.delete(id)]))
  changed(ids)
}

export const noteIds = () => notes.keys()

const openNote = (id: string) => `riff-note-${id}`
/** Notes that syncing had to leave alone. */
const waiting = new Set<string>()

/** Keep syncing away from a note while somebody has it open, in any window. Returns how to let go. */
export function holdNote(id: string): () => void {
  let release = () => {}
  const until = new Promise<void>((go) => { release = go })
  void navigator.locks?.request(openNote(id), { mode: 'shared' }, () => until)
  return () => {
    release()
    if (waiting.delete(id)) changed([id])
  }
}

/** Whether nobody has a note open. */
export const isNoteFree = async (id: string): Promise<boolean> => {
  if (!navigator.locks) return true
  const free = await navigator.locks.request(openNote(id), { ifAvailable: true }, (lock) => !!lock)
  if (!free) waiting.add(id)
  return free
}

/** For syncing: swap in another version of a note (null removes it) if nobody has it open and `same` agrees with what is stored now. */
export async function swapNote(id: string, same: (now: IdeaNote | null) => boolean, next: IdeaNote | null): Promise<'done' | 'changed' | 'busy' | 'failed'> {
  const swap = async () => {
    let agreed = false
    const ok = await notes.change(id, (raw) => {
      agreed = same(normalizeNote(raw))
      return agreed ? next : undefined
    })
    if (ok && agreed) changed([id], true)
    return !ok ? 'failed' as const : agreed ? 'done' as const : 'changed' as const
  }
  if (!navigator.locks) return swap()
  return navigator.locks.request(openNote(id), { ifAvailable: true }, (lock) => {
    if (lock) return swap()
    waiting.add(id)
    return 'busy'
  }) as Promise<'done' | 'changed' | 'busy' | 'failed'>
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

export const hasMemo = async (id: string) => (await memos.keys()).includes(id)
export async function copyMemo(from: string, to: string) {
  const m = await memos.get(from)
  return !m || memos.put(to, m)
}
/** The sound of a memo whose note is gone for good. */
export const dropMemo = (id: string) => memos.delete(id)
