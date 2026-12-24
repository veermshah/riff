import { accountClient, AccountError, accountThrough, remoteOf, type AccountUser } from '@shared/account'
import { ACCOUNT, accountsOn } from '@shared/accountConfig'
import { emptyReport, syncCollection, SyncError, type Collection, type Remote, type Report, type SyncTrouble, type Table } from '@shared/sync'
import { api, store as local } from './api'
import { notes, songs } from './collections'
import { loadSong, onSongs, songIds } from './library'
import { noteIds, onNotes } from './notebook'
import { claim, computerName, everSignedIn, forgetAccount, keepHere, lastSeen, marksOf, nameComputer, noteMaker, seen, sortOut } from './syncStore'

// Who is signed in, and when to sync: a few seconds after you stop changing
// things, when Riff opens, and when you come back to it. Nothing here is needed
// to make music. Signed out or offline, Riff works the same.

export interface Count {
  songs: number
  notes: number
}
const NONE: Count = { songs: 0, notes: 0 }

export interface AccountState {
  user: AccountUser | null
  /** The account signed out by itself, and this was its email. */
  ended: string | null
  syncing: boolean
  /** When everything was last in step, by this computer's clock. */
  synced: number | null
  /** What stands in the way, in words. */
  problem: { kind: SyncTrouble; text: string } | null
  /** Single songs or notes that can't be synced. */
  stuck: { id: string; title: string; text: string }[]
  /** Things here that belong to another account, or were told to stay out of this one. */
  others: Count
  /** Things made here while nobody was signed in: they wait for the person to say whose they are. */
  unsure: Count
  computer: string
}

export const hasAccounts = accountsOn()

const USER = 'riff.account'
const SYNCED = 'riff.synced'

const readUser = (): AccountUser | null => {
  try {
    const u = JSON.parse(local.get(USER) ?? 'null') as Partial<AccountUser> | null
    return typeof u?.id === 'string' && typeof u.email === 'string' ? { id: u.id, email: u.email } : null
  } catch {
    return null
  }
}

// On the desktop the main process holds the session and does the talking.
const { desktop } = api
export const account = desktop
  ? accountThrough((what, args) => desktop.call('account:do', what, args))
  : accountClient({ config: ACCOUNT, fetch: (...args) => window.fetch(...args) })

let state: AccountState = {
  user: hasAccounts ? readUser() : null, ended: null, syncing: false, synced: Number(local.get(SYNCED)) || null,
  problem: null, stuck: [], others: NONE, unsure: NONE, computer: ''
}
const watchers = new Set<() => void>()
const set = (change: Partial<AccountState>) => {
  state = { ...state, ...change }
  watchers.forEach((w) => w())
}
export const accountState = () => state
export const onAccount = (cb: () => void) => {
  watchers.add(cb)
  return () => { watchers.delete(cb) }
}

/** Things worth telling the person when they happen, such as a song that was kept twice. */
let tell: (msg: string) => void = () => {}
export const onAccountNews = (cb: (msg: string) => void) => {
  tell = cb
  return () => { if (tell === cb) tell = () => {} }
}

// ---------------------------------------------------------------------------
// When
// ---------------------------------------------------------------------------

/** Notes on who made what, still being written. */
let noting: Promise<unknown> = Promise.resolve()

/** Let a burst of changes finish, but don't wait for ever. */
const QUIET = 4000
const AT_MOST = 20_000
/** Coming back to the window doesn't have to ask the account every time. */
const FRESH = 20_000
const RETRY = [15_000, 60_000, 5 * 60_000]

const touched: Record<Table, Set<string>> = { songs: new Set(), notes: new Set() }
let timer = 0
let since = 0
let fails = 0
let last = 0
/** The first round after starting looks at everything: changes may have been made while signed out or in a hurry. */
let whole = true

function plan(ms: number) {
  window.clearTimeout(timer)
  timer = window.setTimeout(() => void syncNow(), ms)
}

/** Something was changed or deleted here. */
export function noticeChange(table: Table, id: string) {
  touched[table].add(id)
  // Whoever is signed in made this, or whoever was until the session ended by itself.
  const last = lastSeen()
  const by = state.user?.id ?? (last && (last.left ? '' : last.id))
  if (by !== null) noting = noting.then(() => noteMaker(table, id, by)).catch(() => {})
  if (!state.user) return
  since ||= Date.now()
  plan(Math.max(0, Math.min(QUIET, since + AT_MOST - Date.now())))
}

const comeBack = () => {
  if (document.visibilityState === 'visible' && state.user && Date.now() - last > FRESH) void syncNow()
}

/** Whatever was in use, such as a recording, is done. */
export function resumeSync() {
  if (state.user && waiting) plan(300)
}
let waiting = false

let started = false
export function startAccount() {
  if (!hasAccounts || started) return
  started = true
  void computerName().then((computer) => set({ computer }))
  onSongs((id, synced) => { if (!synced) noticeChange('songs', id) })
  onNotes((ids, synced) => { if (!synced) ids.forEach((id) => noticeChange('notes', id)) })
  window.addEventListener('focus', comeBack)
  document.addEventListener('visibilitychange', comeBack)
  window.addEventListener('online', () => { if (state.user) void syncNow() })
  // Signing in or out in one window goes for all of them.
  window.addEventListener('storage', (e) => {
    if (e.key === SYNCED) set({ synced: Number(e.newValue) || null })
    if (e.key !== USER) return
    const user = readUser()
    if (user?.id === state.user?.id) return
    enter(user, 'heard')
    if (user) void syncNow()
  })
  if (state.user) void renew()
}

/** The session lasts a week from the last time it was looked at, so look at it whenever Riff opens. */
async function renew() {
  const mine = state.user
  const now = await account.me().catch(() => mine)
  if (state.user !== mine || !mine) return
  if (!now) return end()
  if (now.id !== mine.id) enter(now)
  void syncNow()
}

/** Somebody else signed in in another tab: carry on as them, like that tab. */
async function follow() {
  const mine = state.user
  const now = await account.me().catch(() => undefined)
  if (state.user !== mine) return
  // Couldn't ask. The next try will find out.
  if (now === undefined) return plan(RETRY[0])
  if (!now) return end()
  if (now.id !== mine?.id) enter(now)
  void syncNow()
}

// ---------------------------------------------------------------------------
// Syncing
// ---------------------------------------------------------------------------

const SAY: Record<SyncTrouble, string> = {
  offline: "You're offline, or your account can't be reached. Your songs are safe on this computer and sync when you're back.",
  'signed-out': "You've been signed out.",
  switched: 'Somebody else is signed in now.',
  full: 'Your account is full. Delete songs you no longer need, then sync again.',
  server: 'Your account is having trouble right now. Riff keeps trying.',
  storage: "Riff can't store songs on this computer, so syncing stopped. Free up some space, then sync again.",
  'too-big': 'Too big to sync. It stays on this computer. Save a project file to move it.',
  newer: "This computer's Riff can't read the version in your account. Update Riff here if another computer has a newer one. What is on this computer stays as it is."
}

let running: Promise<void> | null = null
let next: Promise<void> | null = null

/**
 * Bring this computer and the account together. `all` also looks for changes nobody told us about.
 * Asked for during a round, another one follows it: what was changed meanwhile may have been missed.
 */
export function syncNow(all = false): Promise<void> {
  if (!state.user) return Promise.resolve()
  whole ||= all
  if (running) {
    return (next ??= running.then(() => {
      next = null
      return syncNow()
    }))
  }
  running = round().finally(() => { running = null })
  return running
}

const IDS = { songs: songIds, notes: noteIds }

/** What here isn't in this account, and why. */
async function countOthers(): Promise<Pick<AccountState, 'others' | 'unsure'>> {
  const [others, unsure] = [{ ...NONE }, { ...NONE }]
  for (const table of ['songs', 'notes'] as const) {
    const ids = await IDS[table]()
    const sorted = await sortOut(state.user!.id, table, ids)
    others[table] = ids.filter((id) => sorted.others.has(id)).length
    unsure[table] = ids.filter((id) => sorted.unsure.has(id)).length
  }
  return { others, unsure }
}

/** One window at a time. */
const inTurn = (work: () => Promise<void>): Promise<void> =>
  navigator.locks ? (navigator.locks.request('riff-sync', work) as Promise<void>) : work()

async function round() {
  const { user } = state
  if (!user) return
  window.clearTimeout(timer)
  const all = whole
  const taken = { songs: [...touched.songs], notes: [...touched.notes] }
  touched.songs.clear()
  touched.notes.clear()
  since = 0
  last = Date.now()
  whole = false
  set({ syncing: true })
  const putBack = () => {
    for (const t of ['songs', 'notes'] as const) taken[t].forEach((id) => touched[t].add(id))
    whole ||= all
  }
  try {
    const report = emptyReport()
    await noting
    await inTurn(async () => {
      const remote = guarded(user)
      const one = async <T>(c: Collection<T>) => {
        const before = report.waiting.length
        await syncCollection(c, remote, all ? { all: true } : { touched: taken[c.table] }, report)
        report.waiting.slice(before).forEach((id) => touched[c.table].add(id))
      }
      await one(songs(user.id))
      await one(notes(user.id))
    })
    if (state.user?.id !== user.id) return
    fails = 0
    waiting = report.waiting.length > 0
    await show(report)
    // Copies that were just made still have to go up.
    if (report.copies.length) void syncNow()
  } catch (err) {
    putBack()
    if (state.user?.id !== user.id) return
    const kind: SyncTrouble = err instanceof SyncError ? err.kind : 'server'
    // Never what was in a song, only what went wrong.
    if (!(err instanceof SyncError)) console.error('Syncing stopped:', err instanceof Error ? err.name : 'unknown')
    if (kind === 'signed-out') return end()
    if (kind === 'switched') return follow()
    set({ syncing: false, problem: { kind, text: SAY[kind] } })
    plan(RETRY[Math.min(fails++, RETRY.length - 1)])
  }
}

/**
 * Deleting something leaves a marker in the account, so rows never just vanish.
 * If they have, the account was emptied on another computer, which also ended this
 * sign-in. Make sure of that before sending everything again.
 */
function guarded(user: AccountUser): Remote {
  const remote = remoteOf(account, user.id)
  const stillIn = async () => {
    const now = await account.me()
    if (now?.id !== user.id) throw new SyncError(now ? 'switched' : 'signed-out')
  }
  return {
    ...remote,
    heads: async (table) => {
      const heads = await remote.heads(table)
      if (!heads.length && (await marksOf(user.id, table).ids()).length) await stillIn()
      return heads
    },
    read: async (table, id) => {
      const row = await remote.read(table, id)
      if (!row) await stillIn()
      return row
    }
  }
}

async function show(report: Report) {
  const full = report.problems.find((p) => p.kind === 'full' || p.kind === 'server' || p.kind === 'storage')
  const stuck = await Promise.all(report.problems.filter((p) => p.kind === 'too-big' || p.kind === 'newer').map(async (p) => ({
    id: p.id, title: (p.table === 'songs' ? (await loadSong(p.id))?.project.title : 'A note') ?? 'A song', text: SAY[p.kind]
  })))
  // Tried again next time, in case it got smaller or there is room now.
  report.problems.forEach((p) => touched[p.table].add(p.id))
  if (!full) local.set(SYNCED, String(Date.now()))
  set({ syncing: false, problem: full ? { kind: full.kind, text: SAY[full.kind] } : null, stuck, ...(await countOthers()), ...(full ? {} : { synced: Date.now() }) })
  if (full?.kind === 'server') plan(RETRY[Math.min(fails++, RETRY.length - 1)])
  for (const c of report.copies) {
    tell(`"${c.title.replace(/ \([^()]*\)$/, '')}" was also changed on ${c.from || 'another computer'}. Both versions are in your songs, yours as "${c.title}".`)
  }
}

// ---------------------------------------------------------------------------
// In and out
// ---------------------------------------------------------------------------

/** `how` nobody is signed in any more: left on purpose, ended by itself, or heard from another tab, which has noted it. */
function enter(user: AccountUser | null, how: 'left' | 'ended' | 'heard' = 'ended') {
  if (state.user?.id !== user?.id) local.set(SYNCED, null)
  const last = user?.id ?? state.user?.id
  if (last && how !== 'heard') seen(last, !user && how === 'left')
  local.set(USER, user && JSON.stringify(user))
  whole = true
  fails = 0
  waiting = false
  window.clearTimeout(timer)
  set({ user, ended: null, syncing: false, synced: Number(local.get(SYNCED)) || null, problem: null, stuck: [], others: NONE, unsure: NONE })
}

/** The session ended without anybody asking for it. */
function end() {
  const { user } = state
  enter(null)
  set({ ended: user?.email ?? null })
}

async function arrive(user: AccountUser) {
  // The first person ever to sign in here takes along what was made before.
  if (!(await everSignedIn())) for (const table of ['songs', 'notes'] as const) await claim(user.id, table, await IDS[table]())
  enter(user)
  void syncNow(true)
}

export const signIn = async (email: string, password: string) => arrive(await account.signIn(email, password))
export const confirmEmail = async (email: string, code: string, password: string) => arrive(await account.confirm(email, code, password))
export const resetPassword = async (email: string, code: string, password: string) => arrive(await account.reset(email, code, password))

/** Songs stay on this computer. */
export async function signOut() {
  // What was changed in the last moments still goes up, if that is quick.
  if (touched.songs.size + touched.notes.size) await Promise.race([syncNow(), new Promise((go) => setTimeout(go, 5000))])
  await account.signOut()
  enter(null, 'left')
}

/** Delete what is stored in the account and leave it. Songs stay on this computer. */
export async function deleteAccount(password: string) {
  const { user } = state
  if (!user) return
  await account.remove(password)
  await forgetAccount(user.id)
  enter(null, 'left')
}

/** Put things that aren't in this account into it, on the person's word. */
export async function addToAccount(which: 'others' | 'unsure') {
  const { user } = state
  if (!user) return
  for (const table of ['songs', 'notes'] as const) await claim(user.id, table, (await sortOut(user.id, table, await IDS[table]()))[which])
  await syncNow(true)
}

/** Leave what was made while nobody was signed in on this computer. */
export async function keepOut() {
  const { user } = state
  if (!user) return
  for (const table of ['songs', 'notes'] as const) await keepHere(table, (await sortOut(user.id, table, await IDS[table]())).unsure)
  set(await countOthers())
}

export async function renameComputer(name: string) {
  nameComputer(name)
  set({ computer: await computerName() })
}

export const isTrouble = (err: unknown): err is AccountError => err instanceof AccountError
