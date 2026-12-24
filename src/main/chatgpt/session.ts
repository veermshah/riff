import { app, net, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Settings } from '@shared/ipc'
import type { TokenResult } from '@shared/openai'
import { readSecret, writeSecret } from '../secrets'
import { AuthError, endpoints, refresh, revoke, signIn, type Registration, type Tokens } from './oauth'

// The ChatGPT sign-in as this computer keeps it: one file, encrypted when the
// system can, that never leaves the main process.

interface Saved {
  /** Tells OpenAI this copy of Riff from others. Made once and kept for good. */
  hostId: string
  /** Everyone who has allowed Riff here, most recent first. */
  accounts: Registration[]
  /** The account in use. */
  active: (Tokens & { clientId: string }) | null
  /** The musician has been told that their plan is being used. */
  told?: boolean
}

const SECRET = 'chatgpt'
const MAX_ACCOUNTS = 5
/** Renew this long before a token runs out, so a long request doesn't outlive it. */
const EARLY = 5 * 60_000

// Chromium's network stack knows about the system's proxy and certificates.
const web = ((input: string, init?: RequestInit) => net.fetch(input, init)) as typeof fetch

/** A stand-in for OpenAI on this computer, for tests. Never in a packaged app. */
const mock = !app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.RIFF_DEV_OPENAI ?? '') ? process.env.RIFF_DEV_OPENAI! : null
export const at = mock ? endpoints(web, mock, `${mock}/v1`) : endpoints(web)

const load = (): Saved => {
  const s = readSecret<Partial<Saved>>(SECRET)
  return { hostId: s?.hostId ?? `urn:uuid:${randomUUID()}`, accounts: s?.accounts ?? [], active: s?.active ?? null, told: s?.told === true }
}
const save = (s: Saved) => writeSecret(SECRET, s)

let changed = () => {}
/** Told whenever the account in use changes by itself, as when a sign-in ends. */
export const onChange = (cb: () => void) => { changed = cb }

export function accounts(): Settings['chatgpt'] {
  const { accounts, active } = load()
  const show = (a: Registration) => ({ id: a.clientId, email: a.email || 'ChatGPT account' })
  const current = accounts.find((a) => a.clientId === active?.clientId)
  return { account: current ? show(current) : null, saved: accounts.filter((a) => a !== current).map(show) }
}

let attempt: AbortController | null = null
export const cancelSignIn = () => attempt?.abort()

/** Resolves to whether this is the first time. Throws an AuthError when it didn't work out. */
export async function connect(account?: string): Promise<{ first: boolean }> {
  attempt?.abort()
  const mine = new AbortController()
  attempt = mine
  const before = load()
  // The host id has to outlast this attempt, whatever comes of it.
  save(before)
  const remember = (s: Saved, r: Registration) => [r, ...s.accounts.filter((a) => a.clientId !== r.clientId)].slice(0, MAX_ACCOUNTS)
  try {
    const { registration, tokens } = await signIn({
      at, hostId: before.hostId, account: before.accounts.find((a) => a.clientId === account), signal: mine.signal,
      open: (url) => shell.openExternal(url)
    })
    const s = load()
    const old = s.active
    save({ ...s, accounts: remember(s, registration), active: { ...tokens, clientId: registration.clientId }, told: true })
    // One sign-in at a time: the one it replaces isn't left open.
    if (old) void revoke(at, old.clientId, old.refresh)
    return { first: !s.told }
  } catch (err) {
    if (err instanceof AuthError && err.registration) {
      const s = load()
      save({ ...s, accounts: remember(s, err.registration) })
    }
    throw err
  } finally {
    if (attempt === mine) attempt = null
  }
}

export async function disconnect(): Promise<{ confirmed: boolean }> {
  cancelSignIn()
  const s = load()
  if (!s.active) return { confirmed: true }
  save({ ...s, active: null })
  return { confirmed: await revoke(at, s.active.clientId, s.active.refresh) }
}

const SIGNED_OUT = "You're signed out of ChatGPT. Sign in again in Settings."

/** The renewal under way. A refresh token works once, so everyone waits for the same one. */
let renewing: Promise<TokenResult> | null = null

/** A token to send with a request. `rejected` is one that was just turned down. */
export async function token(rejected?: string): Promise<TokenResult> {
  if (renewing) return renewing
  const { active } = load()
  if (!active) return { ok: false, error: SIGNED_OUT }
  if (active.access !== rejected && active.expires - Date.now() > EARLY) return { ok: true, token: active.access }
  return (renewing = renew(active).finally(() => { renewing = null }))
}

async function renew(used: NonNullable<Saved['active']>): Promise<TokenResult> {
  try {
    const fresh = await refresh(at, used.clientId, used.refresh)
    const s = load()
    // Signed out, or in to another account, while waiting.
    if (s.active?.refresh !== used.refresh) {
      void revoke(at, used.clientId, fresh.refresh)
      return s.active ? { ok: true, token: s.active.access } : { ok: false, error: SIGNED_OUT }
    }
    save({ ...s, active: { ...fresh, clientId: used.clientId } })
    return { ok: true, token: fresh.access }
  } catch (err) {
    if (!(err instanceof AuthError)) return { ok: false, error: 'Something went wrong with your ChatGPT sign-in. Try again.' }
    if (err.kind === 'signed-out' || err.kind === 'unknown-client') {
      const s = load()
      // Another copy of Riff may have renewed it first.
      if (s.active && s.active.refresh !== used.refresh) return { ok: true, token: s.active.access }
      save({ ...s, active: null, accounts: err.kind === 'unknown-client' ? s.accounts.filter((a) => a.clientId !== used.clientId) : s.accounts })
      changed()
    } else if (used.expires > Date.now()) {
      // Couldn't renew yet, but the old one has a little time left.
      return { ok: true, token: used.access }
    }
    return { ok: false, error: err.message }
  }
}
