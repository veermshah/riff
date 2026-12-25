import { normalizeNote, noteTitle, type IdeaNote } from '@shared/notes'
import { audioIds, isBlank, normalizeProject, type Project } from '@shared/project'
import { uniqueId } from '@shared/song'
import { copyTitle, fingerprint, SyncError, type Collection, type Outcome, type Table } from '@shared/sync'
import { storedTakes } from './audioStore'
import { loadSong, saveSong, songIds, swapSong, type SongRecord } from './library'
import { copyMemo, dropMemo, hasMemo, isNoteFree, loadNote, noteIds, saveNote, swapNote } from './notebook'
import { copyRelease, forgetRelease, hasRelease } from './releaseStore'
import { computerName, dropKept, goneFrom, homeOf, keep, listKept, marksOf, noteMaker, setHome, sortOut, type Kept } from './syncStore'

// The songs and notes on this computer, as the sync in shared/sync.ts sees them.
//
// Only what is put in a parcel by pack() leaves the computer: the song itself and
// which computer has its recordings. Recordings, covers, legal names, the
// conversation with the AI and every key or sign-in are stored elsewhere and
// never read here, except to see whether they exist.
//
// And because those exist only here, whatever another computer throws away is
// put aside first if any of them go with it.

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

/** What a row says it holds, if this Riff can read it. */
const contents = (data: Record<string, unknown> | null, what: 'project' | 'note'): Record<string, unknown> | null => {
  if (typeof data?.v !== 'number' || data.v > FORMAT) return null
  const c = data[what]
  return c && typeof c === 'object' && !Array.isArray(c) ? (c as Record<string, unknown>) : null
}

/** Remember where recordings are, unless that is known already. */
function learnHomes(found: Record<string, unknown>) {
  for (const [take, home] of Object.entries(found)) {
    if (typeof home === 'string' && home) void homeOf(take).then((known) => { if (!known) void setHome(take, home.slice(0, 60)) })
  }
}

/** Do something with a song nobody has open, here or in another window. */
async function alone(id: string, act: () => Promise<Outcome>): Promise<Outcome> {
  if (!navigator.locks) return act()
  return navigator.locks.request(`riff-song-${id}`, { ifAvailable: true }, (lock) => (lock ? act() : 'busy')) as Promise<Outcome>
}

/** Wait until this window has let go of a song, but not for ever. */
const released = async (id: string) => {
  await navigator.locks?.request(`riff-song-${id}`, { signal: AbortSignal.timeout(3000) }, () => {}).catch(() => {})
}

async function notMine(account: string, table: Table, ids: () => Promise<string[]>): Promise<Set<string>> {
  const { others, unsure } = await sortOut(account, table, await ids())
  return new Set([...others, ...unsure])
}

const print = (r: SongRecord | null) => (r ? fingerprint(r.project) : null)

export function songs(account: string): Collection<SongRecord> {
  /** Put the song aside if this version drops recordings that are stored here, or the song has a cover or legal names, which are only here. */
  const protect = async (now: SongRecord | null, next: SongRecord | null, by: string) => {
    if (!now) return
    const stays = new Set(next ? audioIds(next.project) : [])
    const dropped = audioIds(now.project).filter((id) => !stays.has(id))
    const here = dropped.length ? await storedTakes() : null
    if (!dropped.some((id) => here!.has(id)) && (next || !(await hasRelease(now.project.id)))) return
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
      const p = contents(row.data, 'project')
      // Anything can be made into an empty song, and that must not take the place of a real one.
      if (!Array.isArray(p?.sections) || !p.sections.length) return null
      learnHomes((row.data!.takes ?? {}) as Record<string, unknown>)
      return { project: { ...normalizeProject(p), id: row.id }, turns: here?.turns ?? [], updatedAt: row.updatedAt }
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
      await copyRelease(id, copy.project.id)
      await noteMaker('songs', copy.project.id, account)
      if (!(await saveSong(copy, !!song))) throw new SyncError('storage')
      if (song) {
        // Changed while the copy was being stored: start over with the newest.
        if (!same(song.read()) || !song.free()) {
          await swapSong(copy.project.id, () => true, null)
          await forgetRelease(copy.project.id)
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
    foreign: () => notMine(account, 'songs', songIds)
  }
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

export function notes(account: string): Collection<IdeaNote> {
  return {
    table: 'notes',
    ids: noteIds,
    get: loadNote,
    async pack(n) {
      // The sound of a memo doesn't travel, only the name of the computer that has it.
      let home = n.memo ? await homeOf(n.id) : null
      if (n.memo && !home && (await hasMemo(n.id))) await setHome(n.id, (home = await computerName()))
      return { title: '', data: { v: FORMAT, device: await computerName(), note: n, ...(home ? { memo: home } : {}) } }
    },
    // When it was last touched is no reason to keep two of them.
    content: ({ updatedAt: _u, ...n }) => n,
    unpack(row) {
      const n = normalizeNote(contents(row.data, 'note'))
      if (n) learnHomes({ [row.id]: row.data!.memo })
      return n && { ...n, id: row.id }
    },
    async replace(id, same, next, from) {
      const now = await loadNote(id)
      if (now && !next && (await hasMemo(id)) && !(await keep({ title: noteTitle(now), note: now, by: from.device, deleted: true }))) throw new SyncError('storage')
      const done = await swapNote(id, same, next)
      if (done === 'failed') throw new SyncError('storage')
      return done
    },
    async fork(id, same) {
      const now = await loadNote(id)
      if (!now || !same(now)) return { outcome: 'changed' }
      if (!(await isNoteFree(id))) return { outcome: 'busy' }
      const copy = { ...now, id: uniqueId('n') }
      await noteMaker('notes', copy.id, account)
      if (!(await copyMemo(id, copy.id)) || !(await saveNote(copy))) throw new SyncError('storage')
      const home = await homeOf(id)
      if (home) await setHome(copy.id, home)
      return { outcome: 'done', title: noteTitle(now) }
    },
    marks: marksOf(account, 'notes'),
    gone: goneFrom('notes'),
    foreign: () => notMine(account, 'notes', noteIds)
  }
}

// ---------------------------------------------------------------------------
// Set aside
// ---------------------------------------------------------------------------

/** Bring back something another computer took away. */
export async function bringBack(k: Kept): Promise<boolean> {
  if (k.project) {
    const project = { ...normalizeProject(k.project), id: uniqueId('song'), title: copyTitle(k.title, '') }
    await copyRelease(k.project.id, project.id)
    if (!(await saveSong({ project, turns: [], updatedAt: Date.now() }, false))) return false
  } else {
    const note = normalizeNote(k.note)
    if (!note || !(await saveNote(note))) return false
  }
  await dropKept(k.key)
  return true
}

/** Delete it here too, for good. The library clears away recordings nothing refers to any more. */
export async function letGo(k: Kept) {
  await dropKept(k.key)
  if (k.note) await dropMemo(k.note.id)
  const { project } = k
  // The cover and names are still needed if the song, or another version of it set aside, is here.
  if (project && !(await loadSong(project.id)) && !(await listKept())?.some((o) => o.project?.id === project.id)) await forgetRelease(project.id)
}
