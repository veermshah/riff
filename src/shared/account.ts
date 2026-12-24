import type { AccountConfig } from './accountConfig'
import { SyncError, TABLES, type Head, type Parcel, type Remote, type Row, type SyncTrouble, type Table } from './sync'

// Talks to the account's server: Neon Auth for signing in, Neon's Data API for
// songs and notes. On the desktop this runs in the main process, which keeps the
// session encrypted; the page only ever sees who is signed in. On the web it runs
// in the page, and the session is a cookie that scripts can't read.
//
// Plain requests rather than Neon's SDK: Riff needs a dozen of them, and the SDK
// keeps its session in the page, where the desktop app must not have it.

export interface AccountUser {
  id: string
  email: string
}

export type AccountTrouble =
  | SyncTrouble
  /** The email or password is wrong. */
  | 'credentials'
  /** The account's email hasn't been confirmed yet. */
  | 'unconfirmed'
  | 'code'
  | 'input'
  /** The browser refuses the cookie that keeps you signed in. */
  | 'cookies'

export class AccountError extends SyncError {
  constructor(readonly trouble: AccountTrouble, message: string) {
    super(trouble === 'credentials' || trouble === 'unconfirmed' || trouble === 'code' || trouble === 'input' || trouble === 'cookies' ? 'server' : trouble, message)
  }
}

export interface AccountApi {
  /** Who is signed in, asked of the server. Null when nobody is any more. */
  me(): Promise<AccountUser | null>
  /** Sends a code to the address. */
  signUp(email: string, password: string): Promise<void>
  resend(email: string): Promise<void>
  confirm(email: string, code: string, password: string): Promise<AccountUser>
  signIn(email: string, password: string): Promise<AccountUser>
  signOut(): Promise<void>
  /** Sends a code for choosing a new password. */
  forgot(email: string): Promise<void>
  reset(email: string, code: string, password: string): Promise<AccountUser>
  /**
   * Deletes everything stored in the account and signs out everywhere. The sign-in
   * goes too where the server allows it. Neon's own service doesn't, so there an
   * empty account stays behind until its owner removes the user.
   */
  remove(password: string): Promise<void>
  /**
   * The songs and notes, as in `Remote`. `account` is whose they should be: if
   * somebody else has signed in meanwhile, in another window say, nothing happens.
   */
  heads(account: string, table: Table): Promise<Head[]>
  read(account: string, table: Table, id: string): Promise<Row | null>
  write(account: string, table: Table, id: string, base: number | null, item: Parcel | null): Promise<number | null>
}

/** One account's side of the sync. */
export const remoteOf = (api: AccountApi, account: string): Remote => ({
  heads: (table) => api.heads(account, table),
  read: (table, id) => api.read(account, table, id),
  write: (table, id, base, item) => api.write(account, table, id, base, item)
})

export const MIN_PASSWORD = 8
export const MAX_PASSWORD = 128

const SAY = {
  offline: "Can't reach your account right now. Check your internet connection and try again.",
  server: 'Your account is having trouble right now. Try again in a few minutes.',
  switched: 'Somebody else is signed in now.',
  signedOut: "You've been signed out. Sign in again to keep syncing.",
  busy: 'Too many tries in a row. Wait a few minutes, then try again.',
  credentials: "That email and password don't match. Check both, or reset your password.",
  password: "That password isn't right.",
  email: "That doesn't look like an email address.",
  short: `Use at least ${MIN_PASSWORD} characters for the password.`,
  long: `Use at most ${MAX_PASSWORD} characters for the password.`,
  wrongCode: "That code isn't right. Check the newest email from Riff.",
  oldCode: 'That code has run out or was already used. Ask for a new one.',
  unconfirmed: "This email isn't confirmed yet. Enter the code we sent you.",
  cookies: 'This browser blocks the cookie that keeps you signed in. Allow cookies for this site, or use the Riff app.',
  origin: "Accounts don't work from this address. Use the Riff website or the app.",
  leaked: 'That password has turned up in a data leak. Choose another one.'
}

/** What the server says, in words for a singer. */
function explain(status: number, code: string): AccountError {
  const of = (t: AccountTrouble, m: string) => new AccountError(t, m)
  if (status === 429 || code === 'TOO_MANY_ATTEMPTS' || code === 'TOO_MANY_REQUESTS') return of('input', SAY.busy)
  switch (code) {
    case 'INVALID_EMAIL_OR_PASSWORD': case 'INVALID_PASSWORD': case 'CREDENTIAL_ACCOUNT_NOT_FOUND': case 'USER_NOT_FOUND': return of('credentials', SAY.credentials)
    case 'EMAIL_NOT_VERIFIED': return of('unconfirmed', SAY.unconfirmed)
    case 'INVALID_OTP': return of('code', SAY.wrongCode)
    case 'OTP_EXPIRED': return of('code', SAY.oldCode)
    case 'PASSWORD_TOO_SHORT': return of('input', SAY.short)
    case 'PASSWORD_TOO_LONG': return of('input', SAY.long)
    case 'PASSWORD_COMPROMISED': return of('input', SAY.leaked)
    case 'INVALID_EMAIL': case 'VALIDATION_ERROR': return of('input', SAY.email)
    case 'INVALID_ORIGIN': case 'MISSING_ORIGIN': case 'MISSING_OR_NULL_ORIGIN': return of('input', SAY.origin)
  }
  if (status === 401) return of('signed-out', SAY.signedOut)
  return of('server', SAY.server)
}

interface Options {
  config: AccountConfig
  fetch: typeof fetch
  /** Where the session cookie is kept, when a browser doesn't do it. */
  jar?: { get(): string | null; set(cookie: string | null): void }
  now?: () => number
}

const TIMEOUT = 30_000
const PAGE = 1000

export function accountClient({ config, fetch, jar, now = Date.now }: Options): AccountApi {
  /** A short-lived pass for the songs, in memory only. */
  let pass: Pass | null = null
  let asking: Promise<Pass> | null = null
  /** Goes up whenever somebody signs in or out, so a late answer can't bring the last one back. */
  let session = 0

  async function send(url: string, init: RequestInit): Promise<{ status: number; body: unknown; headers: Headers }> {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT), cache: 'no-store', redirect: 'error' })
      const text = await res.text()
      let body: unknown = null
      try { body = text ? JSON.parse(text) : null } catch { /* an error page */ }
      return { status: res.status, body, headers: res.headers }
    } catch {
      throw new AccountError('offline', SAY.offline)
    }
  }

  async function auth<T>(method: 'GET' | 'POST', path: string, body?: object): Promise<T> {
    const mine = session
    const cookie = jar?.get()
    const { status, body: said, headers } = await send(`${config.authUrl}/${path}`, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(jar ? { origin: config.origin, ...(cookie ? { cookie } : {}) } : {}) },
      ...(jar ? { credentials: 'omit' as const } : { credentials: 'include' as const }),
      ...(body ? { body: JSON.stringify(body) } : {})
    })
    if (jar && mine === session) {
      const fresh = cookies(headers, cookie)
      if (fresh !== undefined && fresh !== cookie) jar.set(fresh)
    }
    if (status >= 400) throw explain(status, String((said as { code?: unknown } | null)?.code ?? ''))
    return said as T
  }

  const user = (raw: unknown): AccountUser | null => {
    const u = (raw as { user?: { id?: unknown; email?: unknown } } | null)?.user
    return typeof u?.id === 'string' && typeof u.email === 'string' ? { id: u.id, email: u.email } : null
  }

  function forget() {
    session++
    pass = null
    asking = null
  }

  /** Everyone who needs a pass waits for the same one. */
  function token(rejected?: string): Promise<Pass> {
    if (pass && pass.token !== rejected && pass.until - now() > 60_000) return Promise.resolve(pass)
    if (asking) return asking
    const mine = session
    const ask = auth<{ token?: unknown } | null>('GET', 'token').then((r) => {
      if (typeof r?.token !== 'string') throw new AccountError('signed-out', SAY.signedOut)
      if (mine !== session) throw new AccountError('signed-out', SAY.signedOut)
      // How long it lasts, counted from now: this computer's clock may be wrong.
      const { iat, exp, sub } = claims(r.token)
      return (pass = { token: r.token, user: sub, until: now() + Math.max(0, exp - iat) * 1000 })
    }).finally(() => { if (asking === ask) asking = null })
    asking = ask
    return ask
  }

  async function data<T>(account: string, method: string, path: string, body?: object): Promise<T> {
    let rejected: string | undefined
    for (;;) {
      const { token: t, user } = await token(rejected)
      if (user !== account) {
        // An old pass from before accounts were changed in another tab, or a sign that they just were.
        if (rejected) throw new AccountError('switched', SAY.switched)
        rejected = t
        continue
      }
      const { status, body: said } = await send(`${config.dataUrl}/${path}`, {
        method,
        headers: { authorization: `Bearer ${t}`, ...(body ? { 'content-type': 'application/json', prefer: 'return=representation' } : {}) },
        credentials: 'omit',
        ...(body ? { body: JSON.stringify(body) } : {})
      })
      if (status < 300) return said as T
      const code = String((said as { code?: unknown } | null)?.code ?? '')
      // The pass may just have run out. Ask once for another.
      if (status === 401 && !rejected) { rejected = t; continue }
      if (status === 401) throw new AccountError('signed-out', SAY.signedOut)
      if (code === '23505') return [] as T
      // The account itself is gone.
      if (code === '23503') throw new AccountError('signed-out', SAY.signedOut)
      if (code === '23514' || (status === 413 && code !== 'PT413')) throw new AccountError('too-big', 'Too big to sync.')
      if (code === 'PT413') throw new AccountError('full', 'Your account is full.')
      throw new AccountError('server', SAY.server)
    }
  }

  async function signIn(email: string, password: string): Promise<AccountUser> {
    forget()
    const u = user(await auth('POST', 'sign-in/email', { email, password }))
    if (!u) throw new AccountError('server', SAY.server)
    // On the web this is where a blocked cookie shows.
    await token().catch((err: AccountError) => { throw err.kind === 'signed-out' && !jar ? new AccountError('cookies', SAY.cookies) : err })
    return u
  }

  const row = (r: Record<string, unknown>): Row => ({
    id: String(r.id), revision: Number(r.revision), deleted: r.deleted_at !== null,
    data: r.data && typeof r.data === 'object' ? (r.data as Record<string, unknown>) : null,
    device: typeof r.device === 'string' ? r.device : '', updatedAt: Date.parse(String(r.updated_at)) || 0
  })

  return {
    async me() {
      if (jar && !jar.get()) return null
      const u = user(await auth('GET', 'get-session'))
      if (!u) { forget(); jar?.set(null) }
      return u
    },
    async signUp(email, password) {
      // Neon wants a name. Riff doesn't need to know it.
      await auth('POST', 'sign-up/email', { email, password, name: 'Riff musician' })
    },
    async resend(email) {
      await auth('POST', 'email-otp/send-verification-otp', { email, type: 'email-verification' })
    },
    async confirm(email, code, password) {
      await auth('POST', 'email-otp/verify-email', { email, otp: code })
      return signIn(email, password)
    },
    signIn,
    async signOut() {
      const cookie = jar?.get()
      try {
        if (!jar || cookie) await auth('POST', 'sign-out', {})
      } catch (err) {
        // On the desktop, throwing the session away is enough even if the server didn't hear.
        // In a browser only the server can take the cookie back.
        if (!jar) throw err
      }
      forget()
      jar?.set(null)
    },
    async forgot(email) {
      await auth('POST', 'email-otp/request-password-reset', { email })
    },
    async reset(email, code, password) {
      await auth('POST', 'email-otp/reset-password', { email, otp: code, password })
      const u = await signIn(email, password)
      // Whoever knew the old password is out, whatever the project's own setting for this is.
      await auth('POST', 'revoke-other-sessions', {}).catch(() => {})
      return u
    },
    async remove(password) {
      await auth('POST', 'verify-password', { password }).catch((err: AccountError) => {
        throw err.trouble === 'credentials' ? new AccountError('credentials', SAY.password) : err
      })
      const { user } = await token()
      // First everybody else, or another computer would helpfully send its songs again.
      await auth('POST', 'revoke-other-sessions', {})
      for (const table of TABLES) await data(user, 'DELETE', table)
      try {
        await auth('POST', 'delete-user', { password })
      } catch {
        await auth('POST', 'sign-out', {}).catch(() => {})
      }
      forget()
      jar?.set(null)
    },

    async heads(account, table) {
      const all: Head[] = []
      for (;;) {
        const page = await data<Record<string, unknown>[]>(account, 'GET', `${table}?select=id,revision,deleted_at&order=id&limit=${PAGE}&offset=${all.length}`)
        all.push(...page.map((r) => ({ id: String(r.id), revision: Number(r.revision), deleted: r.deleted_at !== null })))
        if (page.length < PAGE) return all
      }
    },
    async read(account, table, id) {
      const [r] = await data<Record<string, unknown>[]>(account, 'GET', `${table}?select=id,revision,deleted_at,updated_at,device,data&id=eq.${encodeURIComponent(id)}`)
      return r ? row(r) : null
    },
    async write(account, table, id, base, item) {
      const values = item ? { title: item.title, data: item.data, device: deviceOf(item) } : { data: null }
      const [r] = base === null
        ? await data<{ revision: number }[]>(account, 'POST', `${table}?select=revision`, { id, ...values })
        : await data<{ revision: number }[]>(account, 'PATCH', `${table}?id=eq.${encodeURIComponent(id)}&revision=eq.${base}&select=revision`, values)
      return r ? Number(r.revision) : null
    }
  }
}

const deviceOf = (p: Parcel) => (typeof p.data.device === 'string' ? p.data.device.slice(0, 60) : '')

interface Pass {
  token: string
  /** The account it opens. */
  user: string
  until: number
}

const claims = (token: string): { iat: number; exp: number; sub: string } => {
  try {
    const c = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { iat?: number; exp?: number; sub?: string }
    return { iat: c.iat ?? 0, exp: c.exp ?? 0, sub: c.sub ?? '' }
  } catch {
    return { iat: 0, exp: 0, sub: '' }
  }
}

/** The session cookie after an answer: undefined when it said nothing about it, null when it was taken away. */
function cookies(headers: Headers, before: string | null | undefined): string | null | undefined {
  let now: string | null | undefined
  const jar = new Map((before ?? '').split('; ').filter(Boolean).map((c) => [c.slice(0, c.indexOf('=')), c] as const))
  for (const line of headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';')
    const name = pair.slice(0, pair.indexOf('='))
    if (!/^__Secure-neon-auth\.[\w.-]+$/.test(name)) continue
    if (/^[^=]+=$/.test(pair) || rest.some((r) => /^\s*max-age=0\s*$/i.test(r))) jar.delete(name)
    else jar.set(name, pair)
    now = [...jar.values()].join('; ') || null
  }
  return now
}

// ---------------------------------------------------------------------------
// Between the page and the main process
// ---------------------------------------------------------------------------

export type AccountAnswer = { ok: true; value: unknown } | { ok: false; trouble: AccountTrouble; error: string }

declare module './desktop' {
  interface DesktopCalls {
    'account:do'(what: string, args: unknown[]): AccountAnswer
    /** What to call this computer before the person has named it. */
    'account:computer'(): string
  }
}

const text = (max: number) => (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= max
const table = (v: unknown) => TABLES.includes(v as Table)
const id = text(80)
const email = text(254)
const code = (v: unknown) => typeof v === 'string' && /^\d{4,10}$/.test(v)
const password = text(1000)
const base = (v: unknown) => v === null || (Number.isSafeInteger(v) && (v as number) > 0)
const parcel = (v: unknown) => {
  if (v === null) return true
  const p = v as Partial<Parcel> | undefined
  return typeof p === 'object' && typeof p.title === 'string' && !!p.data && typeof p.data === 'object' && !Array.isArray(p.data)
}

/** Everything the page may ask for, and what each part has to look like. */
const ASKS: { [K in keyof AccountApi]: ((v: unknown) => boolean)[] } = {
  me: [], signUp: [email, password], resend: [email], confirm: [email, code, password], signIn: [email, password], signOut: [],
  forgot: [email], reset: [email, code, password], remove: [password],
  heads: [id, table], read: [id, table, id], write: [id, table, id, base, parcel]
}

/** Answer a request from the page. Never throws, and never says more than who is signed in. */
export async function answerAccount(client: AccountApi, what: unknown, args: unknown): Promise<AccountAnswer> {
  const checks = typeof what === 'string' && Object.hasOwn(ASKS, what) ? ASKS[what as keyof AccountApi] : null
  if (!checks || !Array.isArray(args) || args.length !== checks.length || !checks.every((ok, i) => ok(args[i]))) {
    return { ok: false, trouble: 'input', error: what === 'confirm' || what === 'reset' ? SAY.wrongCode : 'Something is missing. Check what you typed and try again.' }
  }
  try {
    const value = await (client[what as keyof AccountApi] as (...a: unknown[]) => Promise<unknown>)(...args)
    return { ok: true, value: value ?? null }
  } catch (err) {
    return err instanceof AccountError ? { ok: false, trouble: err.trouble, error: err.message } : { ok: false, trouble: 'server', error: SAY.server }
  }
}

/** The same account, asked through somebody else. */
export function accountThrough(ask: (what: string, args: unknown[]) => Promise<AccountAnswer>): AccountApi {
  const pass = (what: keyof AccountApi) => async (...args: unknown[]) => {
    const a = await ask(what, args)
    if (a.ok) return a.value
    throw new AccountError(a.trouble, a.error)
  }
  return Object.fromEntries((Object.keys(ASKS) as (keyof AccountApi)[]).map((k) => [k, pass(k)])) as unknown as AccountApi
}
