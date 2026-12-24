import { audioIds, isBlank, normalizeProject, type Project } from '@shared/project'
import { uniqueId } from '@shared/song'
import { copyTitle, fingerprint, SyncError, type Collection, type Outcome } from '@shared/sync'
import { storedTakes } from './audioStore'
import { store } from './db'
import { loadSong, saveSong, songIds, swapSong, type SongRecord } from './library'
import { computerName, foreignTo, goneFrom, homeOf, keep, marksOf, setHome } from './syncStore'

// The songs and notes on this computer, as the sync in shared/sync.ts sees them.
// What it may never do is lose a recording: those stay on the computer they were
// made on, so whatever another computer throws away is put aside here first.

/** Raise it when a song or note changes shape in a way an older Riff would damage. */
const FORMAT = 1

/** The song on screen. Its newest version is in the window, not in storage, and nothing may change under a singer. */
export interface OpenSong {
  id: string
  /** The song as it is now, with what is needed to store it. */
  read(): SongRecord
  /** False while recording, while another window has it, or before that is known. */
  free(): boolean
  /** Change it as one step to undo, if `same` still agrees. */
  change(same: (now: Project) => boolean, next: Project, by: string): boolean
  /** Carry on in this copy instead. */
  moveTo(copy: SongRecord): void
}

let open: OpenSong | null = null
export const setOpenSong = (song: OpenSong) => {
  open = song
  return () => { if (open === song) open = null }
}

const asRead = (r: Record<string, unknown>, format = r.v) => typeof format === 'number' && format <= FORMAT

/** Do something with a song nobody has open, here or in another window. */
async function alone(id: string, act: () => Promise<Outcome>): Promise<Outcome> {
  if (!navigator.locks) return act()
  return navigator.locks.request(`riff-song-${id}`, { ifAvailable: true }, (lock) => (lock ? act() : 'busy')) as Promise<Outcome>
}

/** Wait until this window has let go of a song, but not for ever. */
const released = async (id: string) => {
  await navigator.locks?.request(`riff-song-${id}`, { signal: AbortSignal.timeout(3000) }, () => {}).catch(() => {})
}

const print = (r: SongRecord | null) => (r ? fingerprint(r.project) : null)

export function songs(account: string): Collection<SongRecord> {
  /** Put the song aside if this version drops recordings that are stored here. */
  const protect = async (now: SongRecord | null, next: SongRecord | null, by: string) => {
    if (!now) return
    const stays = new Set(next ? audioIds(next.project) : [])
    const dropped = audioIds(now.project).filter((id) => !stays.has(id))
    if (!dropped.length) return
    const here = await storedTakes()
    if (!dropped.some((id) => here.has(id))) return
    if (!(await keep({ title: now.project.title, project: now.project, by, deleted: !next }))) throw new SyncError('storage')
  }

  return {
    table: 'songs',
    ids: songIds,
    async get(id) {
      if (open?.id !== id || !open.free()) return loadSong(id)
      const now = open.read()
      const stored = await loadSong(id)
      if (isBlank(now.project)) return stored
      // What gets sent has to be stored here first.
      if (print(stored) !== print(now) && !(await saveSong(now))) throw new SyncError('storage')
      return now
    },
    async pack({ project }) {
      const here = await storedTakes()
      const name = await computerName()
      const takes: Record<string, string> = {}
      for (const id of audioIds(project)) {
        let home = await homeOf(id)
        if (!home && here.has(id)) await setHome(id, (home = name))
        if (home) takes[id] = home
      }
      return { title: project.title, data: { v: FORMAT, device: name, project, takes } }
    },
    content: (r) => r.project,
    unpack(row, here) {
      const d = row.data!
      if (!asRead(d)) return null
      for (const [take, home] of Object.entries((d.takes ?? {}) as Record<string, unknown>)) {
        if (typeof home === 'string') void homeOf(take).then((known) => { if (!known) void setHome(take, home.slice(0, 60)) })
      }
      return { project: { ...normalizeProject(d.project), id: row.id }, turns: here?.turns ?? [], updatedAt: row.updatedAt }
    },
    async replace(id, same, next, from) {
      if (open?.id === id) {
        const song = open
        // A song deleted elsewhere stays while it is on screen. It goes when another one is opened, unless it was changed.
        if (!next || !song.free()) return 'busy'
        await protect(song.read(), next, from.device)
        if (!song.free() || !song.change((p) => same({ ...song.read(), project: p }), next.project, from.device)) return 'changed'
        if (!(await saveSong({ ...song.read(), project: next.project, updatedAt: next.updatedAt }))) throw new SyncError('storage')
        return 'done'
      }
      return alone(id, async () => {
        await protect(await loadSong(id), next, from.device)
        const done = await swapSong(id, same, next)
        if (done === 'failed') throw new SyncError('storage')
        return done
      })
    },
    async fork(id, same) {
      const song = open?.id === id ? open : null
      if (song && !song.free()) return { outcome: 'busy' }
      const now = song ? song.read() : await loadSong(id)
      if (!now || !same(now)) return { outcome: 'changed' }
      // Both versions play the same recordings: a take's original is never altered, and its tuning is worked out again per song.
      const copy: SongRecord = { ...now, project: { ...now.project, id: uniqueId('song'), title: copyTitle(now.project.title, await computerName()) } }
      if (!(await saveSong(copy, !!song))) throw new SyncError('storage')
      if (song) {
        // Changed while the copy was being stored: start over with the newest.
        if (!same(song.read()) || !song.free()) {
          await swapSong(copy.project.id, () => true, null)
          return { outcome: 'changed' }
        }
        song.moveTo(copy)
        open = null
        await released(id)
      }
      return { outcome: 'done', title: copy.project.title }
    },
    marks: marksOf(account, 'songs'),
    gone: goneFrom('songs'),
    foreign: () => foreignTo(account, 'songs')
  }
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export type AnyNote = { id: string; text: string } & Record<string, unknown>

const notebook = store<AnyNote>({ name: 'riff-library', version: 1, stores: ['songs', 'notes', 'meta'] }, 'notes')
/** The sound of voice memos, under the id of their note. It stays on this computer. */
const memos = store<unknown>({ name: 'riff-memos', version: 1, stores: ['audio'] }, 'audio')

const asNote = (raw: unknown): AnyNote | null => {
  const n = raw as Partial<AnyNote> | null
  return n && typeof n.id === 'string' && typeof n.text === 'string' ? (n as AnyNote) : null
}

const noteWatchers = new Set<() => void>()
/** Called when syncing changed the notebook. */
export const onNotesSynced = (cb: () => void) => {
  noteWatchers.add(cb)
  return () => { noteWatchers.delete(cb) }
}
const tellNotes = () => noteWatchers.forEach((w) => w())

const firstLine = (n: AnyNote) => n.text.trim().split('\n')[0].slice(0, 80) || 'Voice memo'

export function notes(account: string): Collection<AnyNote> {
  return {
    table: 'notes',
    ids: () => notebook.keys(),
    get: async (id) => asNote(await notebook.get(id)),
    pack: async (n) => ({ title: '', data: { v: FORMAT, device: await computerName(), note: n } }),
    // When it was last touched is no reason to keep two of them.
    content: ({ updatedAt: _u, ...n }) => n,
    unpack(row) {
      const n = asRead(row.data!) ? asNote(row.data!.note) : null
      return n && { ...n, id: row.id }
    },
    async replace(id, same, next, from) {
      const now = asNote(await notebook.get(id))
      if (now && !next && (await memos.get(id)) && !(await keep({ title: firstLine(now), note: now, by: from.device, deleted: true }))) throw new SyncError('storage')
      let agreed = false
      const ok = await notebook.change(id, (raw) => ((agreed = same(asNote(raw))) ? next : undefined))
      if (!ok) throw new SyncError('storage')
      if (agreed) tellNotes()
      return agreed ? 'done' : 'changed'
    },
    async fork(id, same) {
      const now = asNote(await notebook.get(id))
      if (!now || !same(now)) return { outcome: 'changed' }
      const copy = { ...now, id: uniqueId('n') }
      const memo = await memos.get(id)
      if (memo) await memos.put(copy.id, memo)
      if (!(await notebook.put(copy.id, copy))) throw new SyncError('storage')
      tellNotes()
      return { outcome: 'done', title: firstLine(now) }
    },
    marks: marksOf(account, 'notes'),
    gone: goneFrom('notes'),
    foreign: () => foreignTo(account, 'notes')
  }
}

/** Bring back something another computer took away. */
export async function bringBack(k: { title: string; project?: Project; note?: AnyNote | ({ id: string } & Record<string, unknown>) }): Promise<boolean> {
  if (k.project) return saveSong({ project: { ...normalizeProject(k.project), id: uniqueId('song'), title: copyTitle(k.title, '') }, turns: [], updatedAt: Date.now() }, false)
  const note = asNote(k.note)
  const ok = !!note && (await notebook.put(note.id, note))
  if (ok) tellNotes()
  return ok
}

/** The sound of a memo whose note is gone for good. Song recordings are cleared by the library. */
export const dropMemo = (note: string) => memos.delete(note)
