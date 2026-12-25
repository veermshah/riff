// Keeping the same songs and notes on several computers.
//
// Every item has a revision that only the database hands out. A computer
// remembers, per item, the last revision it agreed on and a fingerprint of what
// the item said then. From those two facts it can tell who changed what without
// looking at a clock:
//
//   changed here only    send it, on condition that the revision is still the same
//   changed there only   take it
//   changed on both      keep both: theirs keeps the name, ours becomes a copy
//   deleted and changed  the change wins
//
// Something missing here that nobody deleted here is never a deletion. It has
// been lost (a cleared browser, a failed read), so it is fetched again.

export const TABLES = ['songs', 'notes'] as const
export type Table = (typeof TABLES)[number]

/** What the account knows about an item without its contents. */
export interface Head {
  id: string
  revision: number
  deleted: boolean
}

export interface Row extends Head {
  /** Null once deleted. */
  data: Record<string, unknown> | null
  /** The computer that wrote this version. */
  device: string
  /** By the database's clock; only ever shown, never compared. */
  updatedAt: number
}

export interface Parcel {
  title: string
  data: Record<string, unknown>
}

export type SyncTrouble =
  | 'offline' | 'signed-out' | 'too-big' | 'full' | 'server' | 'storage' | 'newer'
  /** Somebody else is signed in now, as after changing accounts in another tab. */
  | 'switched'

/** Nothing more can be done in this round. */
const ENDS: SyncTrouble[] = ['offline', 'signed-out', 'switched']

export class SyncError extends Error {
  constructor(readonly kind: SyncTrouble, message: string = kind) {
    super(message)
  }
}

/** The account's side. Every call may throw a SyncError. */
export interface Remote {
  heads(table: Table): Promise<Head[]>
  read(table: Table, id: string): Promise<Row | null>
  /**
   * Store an item, or delete it when `item` is null, if `base` is still its
   * revision (null: if it isn't there yet). Resolves to the new revision, or to
   * null when another computer was first.
   */
  write(table: Table, id: string, base: number | null, item: Parcel | null): Promise<number | null>
}

/** The last version this computer and the account agreed on. */
export interface Mark {
  revision: number
  /** Fingerprint of the contents; '' when it was deleted. */
  print: string
  /** Versions sent without hearing back. If one of them turns up, it is ours. */
  sent?: string[]
}

export type Outcome =
  | 'done'
  /** It is no longer what it was when we looked. */
  | 'changed'
  /** In use in a way that can't be interrupted, such as a recording. */
  | 'busy'

/** One kind of thing on this computer that syncs. */
export interface Collection<T> {
  table: Table
  ids(): Promise<string[]>
  /** The newest version, safely stored. */
  get(id: string): Promise<T | null>
  /** What is sent. */
  pack(item: T): Promise<Parcel> | Parcel
  /** The part of an item that makes it a different version when it changes. */
  content(item: T): unknown
  /** Read what another computer sent; null when this Riff can't make sense of it. */
  unpack(row: Row, here: T | null): T | null
  /** Swap in another version (null deletes), but only while `same` says it is still what we saw. */
  replace(id: string, same: (now: T | null) => boolean, next: T | null, from: Row): Promise<Outcome>
  /** Keep this version as an item of its own, under a new id. */
  fork(id: string, same: (now: T | null) => boolean): Promise<{ outcome: Outcome; title?: string }>
  marks: {
    get(id: string): Promise<Mark | null>
    set(id: string, mark: Mark | null): Promise<void>
    ids(): Promise<string[]>
  }
  /** Items the person deleted on this computer. */
  gone: {
    ids(): Promise<string[]>
    has(id: string): Promise<boolean>
    forget(id: string): Promise<void>
  }
  /** Items here that this account has no claim to, or none that anybody confirmed. They are left alone. */
  foreign(): Promise<ReadonlySet<string>>
}

export interface Report {
  sent: number
  received: number
  /** Versions kept as copies because both sides had changed. */
  copies: { title: string; from: string }[]
  /** Items left for later because they were in use. */
  waiting: string[]
  problems: { table: Table; id: string; kind: SyncTrouble }[]
}

export const emptyReport = (): Report => ({ sent: 0, received: 0, copies: [], waiting: [], problems: [] })

// ---------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------

/** The database can't store a zero character or half an emoji, and reorders keys. */
const cleanText = (s: string) => s.replace(/\0/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')

/** Plain JSON that comes back from the database the way it went in. */
export function tidy<T>(v: T): T {
  if (typeof v === 'string') return cleanText(v) as T
  if (typeof v === 'number') return (Number.isFinite(v) ? v || 0 : null) as T
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : tidy(x))) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [cleanText(k), tidy(x)])) as T
  return v
}

const sorted = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(sorted)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sorted(x)]))
  return v
}

/** Same contents, same fingerprint, whatever order the keys are in. */
export function fingerprint(content: unknown): string {
  const s = JSON.stringify(sorted(tidy(content))) ?? 'null'
  return `${s.length.toString(36)}-${hash53(s, 1)}${hash53(s, 2)}`
}

/** cyrb53: 53 well-mixed bits. Two of them make an accidental match out of the question. */
function hash53(s: string, seed: number): string {
  let a = 0xdeadbeef ^ seed
  let b = 0x41c6ce57 ^ seed
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, '0')
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

export const DELETED = ''

export type Step =
  | 'nothing'
  /** Both sides say the same: write that down. */
  | 'agree'
  | 'send'
  | 'take'
  /** Keep our version as a copy, then take theirs. */
  | 'copy'
  /** Nothing left on either side. */
  | 'forget'

/**
 * What to do about one item. Fingerprints: '' is deleted, null is not known here
 * (`here`) or not there at all (`there`). `mark` is what both last agreed on.
 */
export function decide(mark: Pick<Mark, 'print' | 'sent'> | null, here: string | null, there: string | null): Step {
  if (there === null) return here ? 'send' : 'forget'
  if (here === there) return 'agree'
  if (here === null) return there === DELETED ? 'agree' : 'take'
  // What the account has is something this computer knew or wrote itself.
  if (mark && (there === mark.print || mark.sent?.includes(there))) return 'send'
  if (mark && here === mark.print) return 'take'
  if (here === DELETED) return 'take'
  if (there === DELETED) return 'send'
  return 'copy'
}

/**
 * Whose an item on this computer is. `keptBy`: accounts it is in. `by`: who was
 * signed in when it was made, '' for nobody, undefined when that wasn't noted.
 * `shared`: somebody has used an account here before, so "nobody" could be anyone.
 */
export function whose({ keptBy, by }: { keptBy: string[]; by?: string }, account: string, shared: boolean): 'mine' | 'other' | 'unsure' {
  if (keptBy.length) return keptBy.includes(account) ? 'mine' : 'other'
  if (by) return by === account ? 'mine' : 'other'
  return by === '' || shared ? 'unsure' : 'mine'
}

// ---------------------------------------------------------------------------
// Doing it
// ---------------------------------------------------------------------------

const AT_ONCE = 4
const TRIES = 5

/** Everything, or only what was touched here and what the account says has moved on. */
export type Scope = { all: true } | { touched: Iterable<string> }

/**
 * Bring one collection and the account together. Safe to stop anywhere: what was
 * done stays done and the rest is picked up next time. Throws when the account
 * can't be reached at all; trouble with a single item is reported instead.
 */
export async function syncCollection<T>(c: Collection<T>, remote: Remote, scope: Scope, report: Report = emptyReport()): Promise<Report> {
  const heads = new Map((await remote.heads(c.table)).map((h) => [h.id, h]))
  const foreign = await c.foreign()
  const queue = new Set(await c.gone.ids())
  if ('all' in scope) for (const id of [...(await c.ids()), ...(await c.marks.ids()), ...heads.keys()]) queue.add(id)
  else {
    for (const id of scope.touched) queue.add(id)
    for (const h of heads.values()) if ((await c.marks.get(h.id))?.revision !== h.revision) queue.add(h.id)
  }

  // What is in the account already is the account's.
  const work = [...queue].filter((id) => !foreign.has(id) || heads.has(id))
  const worker = async () => {
    for (let id = work.shift(); id !== undefined; id = work.shift()) {
      try {
        const made = await settle(c, remote, id, heads.get(id) ?? null, report)
        if (made) report.copies.push(made)
      } catch (err) {
        if (!(err instanceof SyncError)) throw err
        if (ENDS.includes(err.kind)) {
          work.length = 0
          throw err
        }
        report.problems.push({ table: c.table, id, kind: err.kind })
      }
    }
  }
  // Let every worker finish what it is doing before anything is reported.
  const ends = await Promise.allSettled(Array.from({ length: AT_ONCE }, worker))
  const failed = ends.find((e) => e.status === 'rejected')
  if (failed) throw failed.reason
  return report
}

async function settle<T>(c: Collection<T>, remote: Remote, id: string, first: Head | null, report: Report): Promise<Report['copies'][number] | null> {
  let head = first
  let copy: Report['copies'][number] | null = null
  for (let i = 0; i < TRIES; i++) {
    const item = await c.get(id)
    // Asked after looking, so something deleted a moment ago isn't mistaken for something lost.
    const wasDeleted = await c.gone.has(id)
    const here = item ? fingerprint(c.content(item)) : wasDeleted ? DELETED : null
    const mark = await c.marks.get(id)
    const same = (now: T | null) => (now ? fingerprint(c.content(now)) : null) === (item ? here : null)

    // Only fetch what we haven't seen.
    let row: Row | null = null
    let theirs: T | null = null
    let there: string | null = head ? DELETED : null
    if (head && !head.deleted) {
      if (mark && mark.revision === head.revision && mark.print !== DELETED && here !== null) there = mark.print
      else {
        row = await remote.read(c.table, id)
        head = row
        if (row && !row.deleted) {
          theirs = c.unpack(row, item)
          if (!theirs) throw new SyncError('newer')
          there = fingerprint(c.content(theirs))
        } else there = row ? DELETED : null
      }
    }

    const step = decide(mark, here, there)
    // It was deleted and then came back.
    if (item && wasDeleted) await c.gone.forget(id)
    if (step === 'forget') {
      if (mark) await c.marks.set(id, null)
      if (wasDeleted) await c.gone.forget(id)
      return copy
    }
    if (step === 'agree') {
      if (mark?.revision !== head!.revision || mark.print !== there || mark.sent) await c.marks.set(id, { revision: head!.revision, print: there! })
      if (wasDeleted) await c.gone.forget(id)
      return copy
    }
    if (step === 'send') {
      // Written down first: if the answer gets lost, we'll still know it was us.
      if (here) await c.marks.set(id, { revision: mark?.revision ?? 0, print: mark?.print ?? DELETED, sent: [...(mark?.sent ?? []).filter((x) => x !== here), here].slice(-8) })
      const parcel = item ? await c.pack(item) : null
      const revision = await remote.write(c.table, id, head?.revision ?? null, parcel && { title: cleanText(cleanText(parcel.title).slice(0, 190)), data: tidy(parcel.data) })
      if (revision !== null) {
        await c.marks.set(id, { revision, print: here ?? DELETED })
        if (wasDeleted) await c.gone.forget(id)
        report.sent++
        return copy
      }
      // Another computer was first: look again.
      const now = await remote.read(c.table, id)
      head = now
      continue
    }
    // 'take' or 'copy'. A copy is stored before anything is replaced, so stopping halfway loses nothing.
    if (step === 'copy') {
      const kept = await c.fork(id, same)
      if (kept.outcome === 'busy') return wait(report, id, copy)
      if (kept.outcome === 'changed') continue
      copy = { title: kept.title ?? '', from: row?.device ?? '' }
      // Safe under another name now, so what is still here may go. Stopping at this point doesn't make a second copy.
      await c.marks.set(id, { revision: mark?.revision ?? 0, print: here! })
    }
    // A deletion can be taken without having fetched a row.
    const from = row ?? { ...head!, data: null, device: '', updatedAt: 0 }
    const outcome = await c.replace(id, same, theirs, from)
    if (outcome === 'busy') return wait(report, id, copy)
    if (outcome === 'changed') continue
    await c.marks.set(id, { revision: from.revision, print: there! })
    if (wasDeleted) await c.gone.forget(id)
    report.received++
    return copy
  }
  // It keeps changing under us, here or there. The next round will catch it.
  return wait(report, id, copy)
}

function wait<C>(report: Report, id: string, copy: C): C {
  if (!report.waiting.includes(id)) report.waiting.push(id)
  return copy
}

// ---------------------------------------------------------------------------
// Names for copies
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SUFFIX = / \((?:from [^()]+, )?\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\)$/

/** "Late Night Tape" -> "Late Night Tape (from MacBook, 24 Dec)". A copy of a copy doesn't pile them up. */
export function copyTitle(title: string, device: string, now = new Date(), max = 80): string {
  const name = device.replace(/[()]/g, '').trim().slice(0, 30)
  const suffix = ` (${name ? `from ${name}, ` : ''}${now.getDate()} ${MONTHS[now.getMonth()]})`
  return title.replace(SUFFIX, '').slice(0, max - suffix.length).trimEnd() + suffix
}
