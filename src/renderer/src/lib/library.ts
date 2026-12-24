import { audioIds, emptyProject, normalizeProject, type Project } from '@shared/project'
import type { ChatTurn } from '@shared/ipc'
import { pruneAudio } from './audioStore'
import { store as local } from './api'
import { store } from './db'

// Every song you've made, kept in this browser or app. The song you had open
// last is the one that opens next time.

export interface SongRecord {
  project: Project
  turns: ChatTurn[]
  updatedAt: number
}

const songs = store<SongRecord>({ name: 'riff-library', version: 1, stores: ['songs', 'notes', 'meta'] }, 'songs')
const LAST = 'riff.lastSong'
const OLD_AUTOSAVE = 'riff.autosave.v1'

const cleanTurns = (raw: unknown): ChatTurn[] =>
  (Array.isArray(raw) ? raw : [])
    .filter((t): t is ChatTurn => !!t && typeof t === 'object' && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string')
    .map(({ role, text }) => ({ role, text }))
    .slice(-40)

const clean = (raw: unknown): SongRecord | null => {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<SongRecord>
  return { project: normalizeProject(r.project), turns: cleanTurns(r.turns), updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0 }
}

export const blankRecord = (project: Project = emptyProject()): SongRecord => ({ project, turns: [], updatedAt: Date.now() })

export const saveSong = (r: SongRecord, opened = true) => {
  if (opened) local.set(LAST, r.project.id)
  return songs.put(r.project.id, { ...r, turns: cleanTurns(r.turns) })
}

/**
 * Whether the song on disk now has this take, so a recording's safety copy can
 * go. Gives up when the song closes or can't be saved.
 */
export async function takeIsSaved(song: string, take: string, open: () => boolean): Promise<boolean> {
  // A save already under way doesn't have it yet.
  const since = Date.now() + 100
  for (let i = 0; i < 40; i++) {
    const still = open()
    const r = await loadSong(song)
    if (r && audioIds(r.project).includes(take)) return true
    if (!still) return false
    // Saved since, without it: the recording was undone or deleted.
    if (r && r.updatedAt > since) return true
    await new Promise((done) => setTimeout(done, 250))
  }
  return false
}

export const loadSong = async (id: string) => clean(await songs.get(id))
export const deleteSong = (id: string) => songs.delete(id)

/** All songs, most recently changed first. */
export const listSongs = async (): Promise<SongRecord[]> =>
  (await songs.all()).map(clean).filter((r): r is SongRecord => !!r).sort((a, b) => b.updatedAt - a.updatedAt)

/** The single song older versions kept in localStorage moves into the library. */
async function adoptAutosave(): Promise<SongRecord | null> {
  const raw = local.get(OLD_AUTOSAVE)
  if (!raw) return null
  try {
    const old = JSON.parse(raw) as { song?: unknown; turns?: unknown }
    const record: SongRecord = { project: normalizeProject(old.song), turns: cleanTurns(old.turns), updatedAt: Date.now() }
    // Keep the old copy until the new one is really stored.
    if (await saveSong(record)) local.set(OLD_AUTOSAVE, null)
    return record
  } catch {
    return null
  }
}

/** What to open at start. Also clears out recordings nothing refers to any more. */
export async function openLibrary(): Promise<SongRecord> {
  const adopted = await adoptAutosave()
  const all = await listSongs()
  // Without a readable library there is no telling what is in use, so nothing is cleared.
  if (all.length) void pruneAudio([...all, ...(adopted ? [adopted] : [])].flatMap((r) => audioIds(r.project)))
  const last = local.get(LAST)
  return adopted ?? all.find((r) => r.project.id === last) ?? blankRecord()
}
