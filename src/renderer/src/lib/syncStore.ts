import type { IdeaNote } from '@shared/notes'
import { normalizeProject, type Project } from '@shared/project'
import { whose, type Mark, type Table } from '@shared/sync'
import { api, store as local } from './api'
import { store } from './db'

// What syncing remembers on this computer, next to the songs and never sent.

const DB = { name: 'riff-sync', version: 2, stores: ['marks', 'gone', 'kept', 'homes', 'makers'] }

/** What each account and this computer last agreed on. */
const marks = store<Mark & { account: string; table: Table; id: string }>(DB, 'marks')
/** Things deleted here, until every account they were in has heard. */
const gone = store<{ table: Table; id: string }>(DB, 'gone')
/** What another computer took away while its recordings are stored here. */
const kept = store<Kept>(DB, 'kept')
/** Who was signed in when something was made: an account, or '' for nobody. */
const makers = store<{ table: Table; id: string; account: string }>(DB, 'makers')
/** Which computer has the recording of a take. */
const homes = store<string>(DB, 'homes')

const key = (...parts: string[]) => parts.join('/')

export const marksOf = (account: string, table: Table) => ({
  get: async (id: string): Promise<Mark | null> => marks.get(key(account, table, id)),
  set: async (id: string, m: Mark | null) => { await (m ? marks.put(key(account, table, id), { ...m, account, table, id }) : marks.delete(key(account, table, id))) },
  ids: async () => (await marks.all()).filter((m) => m.account === account && m.table === table).map((m) => m.id)
})

// Several people can use one computer. Whoever was signed in when something was
// made is written down with it, so it never ends up in somebody else's account.

/** Instead of an account: the person said it stays on this computer. */
const NOBODYS = 'this computer'

export interface Sorted {
  mine: Set<string>
  /** Another account's, or told to stay here. */
  others: Set<string>
  /** Made while nobody was signed in, on a computer that has seen an account. */
  unsure: Set<string>
}

/** Whether anybody has ever signed in on this computer. */
export const everSignedIn = async () => local.get(WHO) !== null || (await marks.keys()).length > 0

/** Tell apart whose these things are, and any that were deleted here but not yet everywhere. */
export async function sortOut(account: string, table: Table, ids: string[]): Promise<Sorted> {
  const keptBy = new Map<string, string[]>()
  for (const m of await marks.all()) if (m.table === table && m.revision > 0 && m.print) keptBy.set(m.id, [...(keptBy.get(m.id) ?? []), m.account])
  const by = new Map((await makers.all()).filter((o) => o.table === table).map((o) => [o.id, o.account]))
  const shared = await everSignedIn()
  const out: Sorted = { mine: new Set(), others: new Set(), unsure: new Set() }
  for (const id of new Set([...ids, ...keptBy.keys()])) {
    const w = whose({ keptBy: keptBy.get(id) ?? [], by: by.get(id) }, account, shared)
    out[w === 'mine' ? 'mine' : w === 'other' ? 'others' : 'unsure'].add(id)
  }
  return out
}

/** Note who made something. The first account to have a hand in it keeps it. */
export async function noteMaker(table: Table, id: string, account: string) {
  await makers.change(key(table, id), (now) => (now?.account ? undefined : { table, id, account }))
}

/** Put these in this account, on the person's word. */
export async function claim(account: string, table: Table, ids: Iterable<string>) {
  const wanted = new Set(ids)
  for (const id of wanted) await makers.put(key(table, id), { table, id, account })
  for (const m of await marks.all()) if (m.table === table && m.account !== account && wanted.has(m.id)) await marks.delete(key(m.account, table, m.id))
}
export const keepHere = (table: Table, ids: Iterable<string>) => claim(NOBODYS, table, ids)

/** An account is gone, so nobody can say any more whose its things are. */
export async function forgetAccount(account: string) {
  for (const m of await marks.all()) if (m.account === account) await marks.delete(key(m.account, m.table, m.id))
  for (const o of await makers.all()) if (o.account === account) await makers.delete(key(o.table, o.id))
}

const WHO = 'riff.lastAccount'
/** Who has been signed in here last, and whether they left on purpose. Null when nobody ever was. */
export function lastSeen(): { id: string; left: boolean } | null {
  try {
    const w = JSON.parse(local.get(WHO) ?? 'null') as { id?: unknown; left?: unknown } | null
    return typeof w?.id === 'string' ? { id: w.id, left: w.left === true } : null
  } catch {
    return null
  }
}
export const seen = (id: string, left: boolean) => local.set(WHO, JSON.stringify({ id, left }))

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
