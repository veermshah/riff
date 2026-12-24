import type { IdeaNote } from '@shared/notes'
import { normalizeProject, type Project } from '@shared/project'
import type { Mark, Table } from '@shared/sync'
import { api, store as local } from './api'
import { store } from './db'

// What syncing remembers on this computer, next to the songs and never sent.

const DB = { name: 'riff-sync', version: 1, stores: ['marks', 'gone', 'kept', 'homes'] }

/** What each account and this computer last agreed on. */
const marks = store<Mark & { account: string; table: Table; id: string }>(DB, 'marks')
/** Things deleted here, until every account they were in has heard. */
const gone = store<{ table: Table; id: string }>(DB, 'gone')
/** What another computer took away while its recordings are stored here. */
const kept = store<Kept>(DB, 'kept')
/** Which computer has the recording of a take. */
const homes = store<string>(DB, 'homes')

const key = (...parts: string[]) => parts.join('/')

export const marksOf = (account: string, table: Table) => ({
  get: async (id: string): Promise<Mark | null> => marks.get(key(account, table, id)),
  set: async (id: string, m: Mark | null) => { await (m ? marks.put(key(account, table, id), { ...m, account, table, id }) : marks.delete(key(account, table, id))) },
  ids: async () => (await marks.all()).filter((m) => m.account === account && m.table === table).map((m) => m.id)
})

/** Things here that another account keeps, and this one doesn't. */
export async function foreignTo(account: string, table: Table): Promise<Set<string>> {
  const all = (await marks.all()).filter((m) => m.table === table && m.revision > 0 && m.print)
  const mine = new Set(all.filter((m) => m.account === account).map((m) => m.id))
  return new Set(all.filter((m) => m.account !== account && !mine.has(m.id)).map((m) => m.id))
}

/** Let the account in use take over everything here. */
export async function claimAll(account: string) {
  for (const m of await marks.all()) if (m.account !== account) await marks.delete(key(m.account, m.table, m.id))
}

/** An account is gone, so what it kept is free to go into another. */
export async function forgetAccount(account: string) {
  for (const m of await marks.all()) if (m.account === account) await marks.delete(key(m.account, m.table, m.id))
}

/** Call before deleting a song or note for the person, or it comes back with the next sync. */
export async function rememberDeleted(table: Table, id: string) {
  await gone.put(key(table, id), { table, id })
}
export const goneFrom = (table: Table) => ({
  ids: async () => (await gone.all()).filter((g) => g.table === table).map((g) => g.id),
  has: async (id: string) => !!(await gone.get(key(table, id))),
  forget: async (id: string) => { await gone.delete(key(table, id)) }
})

// ---------------------------------------------------------------------------
// Recordings
// ---------------------------------------------------------------------------

/** Something another computer took away while its recordings are stored here. */
export interface Kept {
  key: string
  title: string
  /** A song as it was before. */
  project?: Project
  /** Or a note with a voice memo. */
  note?: IdeaNote
  /** When it was put here. */
  at: number
  /** The computer that made the change, if known. */
  by: string
  /** Whether the whole song was deleted there, or only recordings in it. */
  deleted: boolean
}

const watchers = new Set<() => void>()
export const onKept = (cb: () => void) => {
  watchers.add(cb)
  return () => { watchers.delete(cb) }
}

export async function keep(what: Omit<Kept, 'key' | 'at'>): Promise<boolean> {
  const k = key(what.project?.id ?? what.note!.id, Date.now().toString(36))
  const ok = await kept.put(k, { ...what, key: k, at: Date.now() })
  watchers.forEach((w) => w())
  return ok
}

/** Null when it can't be read: then nothing it might hold may be cleared away. */
export const listKept = async (): Promise<Kept[] | null> => (await kept.tryAll())?.sort((a, b) => b.at - a.at) ?? null

export const keptSongs = async (): Promise<{ project: Project }[] | null> =>
  (await listKept())?.flatMap((k) => (k.project ? [{ project: normalizeProject(k.project) }] : [])) ?? null

export async function dropKept(k: string) {
  await kept.delete(k)
  watchers.forEach((w) => w())
}

export const homeOf = (take: string) => homes.get(take)
export const setHome = async (take: string, computer: string) => { await homes.put(take, computer) }

// ---------------------------------------------------------------------------
// This computer
// ---------------------------------------------------------------------------

const NAME = 'riff.computer'

function browserName(): string {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const on = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : ''
  return on ? `${browser} on ${on}` : browser
}

/** What this computer is called when its songs turn up on another one. */
export async function computerName(): Promise<string> {
  return local.get(NAME) ?? (api.desktop ? await api.desktop.call('account:computer') : browserName())
}
export const nameComputer = (name: string) => local.set(NAME, name.replace(/[()]/g, '').trim().slice(0, 40) || null)
