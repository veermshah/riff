// Signing in with the person's own Google client: a "Desktop app" client,
// through the system browser, with PKCE.
// https://developers.google.com/identity/protocols/oauth2/native-app

import type { YouTubeProblem } from '@shared/youtube'
import { challenge, random, viaBrowser } from '../loopback'

export interface Google {
  authorize: string
  token: string
  revoke: string
  api: string
  upload: string
  /** How to get there. The app passes its own, which knows about proxies. */
  fetch: typeof fetch
}

/** `mock` is a stand-in on this computer, for tests. */
export const google = (web: typeof fetch, mock?: string | null): Google => ({
  authorize: mock ? `${mock}/o/oauth2/v2/auth` : 'https://accounts.google.com/o/oauth2/v2/auth',
  token: `${mock ?? 'https://oauth2.googleapis.com'}/token`,
  revoke: `${mock ?? 'https://oauth2.googleapis.com'}/revoke`,
  api: `${mock ?? 'https://www.googleapis.com'}/youtube/v3`,
  upload: `${mock ?? 'https://www.googleapis.com'}/upload/youtube/v3/videos`,
  fetch: web
})

const UPLOAD = 'https://www.googleapis.com/auth/youtube.upload'
const READ = 'https://www.googleapis.com/auth/youtube.readonly'
const PATIENCE = 10 * 60_000

export interface Client {
  id: string
  secret: string
}
export interface Tokens {
  access: string
  refresh: string
  /** Milliseconds since 1970. */
  expires: number
  /** When the person signed in. */
  since: number
}

export class YouTubeError extends Error {
  constructor(readonly problem: YouTubeProblem, message: string) {
    super(message)
  }
}

export const OFFLINE = 'Riff couldn’t reach Google. Check your internet connection and try again.'
const str = (v: unknown) => (typeof v === 'string' ? v : '')

async function post(at: Google, url: string, form: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const res = await at.fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000), body: new URLSearchParams(form), headers: { Accept: 'application/json' } })
    const body: unknown = await res.json().catch(() => null)
    return { status: res.status, body: body && typeof body === 'object' ? (body as Record<string, unknown>) : {} }
  } catch {
    throw new YouTubeError('offline', OFFLINE)
  }
}

const WRONG_CLIENT = 'Google doesn’t recognise this client. Copy the client ID and secret again, or make a new one.'

export async function connect(at: Google, client: Client, open: (url: string) => Promise<void>, signal?: AbortSignal, timeout = PATIENCE): Promise<Tokens> {
  // Fresh for every attempt, and never written down.
  const [state, verifier] = [random(), random()]
  return viaBrowser({
    who: 'Google', path: '/', state, open, signal, timeout,
    fail: (message, kind) => new YouTubeError(kind, message),
    known: (err) => err instanceof YouTubeError,
    address: (redirect) => `${at.authorize}?${new URLSearchParams({
      client_id: client.id, redirect_uri: redirect, response_type: 'code', scope: `${UPLOAD} ${READ}`, state,
      code_challenge: challenge(verifier), code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent select_account'
    })}`,
    async finish(q, redirect) {
      const error = q.get('error')
      if (error === 'access_denied') throw new YouTubeError('cancelled', 'You didn’t allow it, so nothing was connected.')
      if (error === 'admin_policy_enforced' || error === 'org_internal') throw new YouTubeError('refused', 'The organisation behind this Google account doesn’t allow it. Use a personal Google account.')
      if (error) throw new YouTubeError('failed', `Google couldn’t sign you in (${error.replace(/[^\w-]/g, '').slice(0, 60)}). Try again.`)
      const code = q.get('code')
      if (!code) throw new YouTubeError('failed', 'Google sent back an incomplete sign-in. Try again.')
      const { status, body } = await post(at, at.token, { grant_type: 'authorization_code', client_id: client.id, client_secret: client.secret, code, code_verifier: verifier, redirect_uri: redirect })
      if (body.error === 'invalid_client') throw new YouTubeError('setup', WRONG_CLIENT)
      if (status !== 200) throw new YouTubeError('failed', `Google didn’t accept the sign-in (${str(body.error).replace(/[^\w-]/g, '').slice(0, 60) || status}). Try again.`)
      const tokens = { ...read(body), refresh: str(body.refresh_token), since: Date.now() }
      if (!tokens.refresh) throw new YouTubeError('failed', 'Google sent back an incomplete sign-in. Try again.')
      // People can leave boxes unticked on Google's page.
      const granted = str(body.scope).split(' ')
      if (!granted.includes(UPLOAD) || !granted.includes(READ)) {
        await revoke(at, tokens.refresh)
        throw new YouTubeError('refused', 'Riff needs both permissions: to upload a video, and to see your channel’s numbers. Connect again and leave both boxes ticked.')
      }
      return tokens
    }
  })
}

function read(body: Record<string, unknown>) {
  const access = str(body.access_token)
  if (!access || str(body.token_type).toLowerCase() !== 'bearer') throw new YouTubeError('failed', 'Google sent back an incomplete sign-in. Try again.')
  const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600
  return { access, expires: Date.now() + seconds * 1000 }
}

const DAY = 86_400_000

export async function refresh(at: Google, client: Client, old: Tokens): Promise<Tokens> {
  const { status, body } = await post(at, at.token, { grant_type: 'refresh_token', client_id: client.id, client_secret: client.secret, refresh_token: old.refresh })
  if (status === 200) return { ...old, ...read(body), refresh: str(body.refresh_token) || old.refresh }
  if (body.error === 'invalid_client') throw new YouTubeError('setup', WRONG_CLIENT)
  if (body.error === 'invalid_grant') {
    const age = Date.now() - old.since
    throw new YouTubeError('expired', age > 6.9 * DAY && age < 30 * DAY
      ? 'Google ended the connection after a week. It does that when your Google project is still marked as “Testing”. Connect again now. To stop it from happening, make a new client in Personal mode, or press “Publish app” in your project.'
      : 'Google ended the connection. That happens when you remove Riff from your Google account or change your password. Connect again.')
  }
  throw new YouTubeError('busy', 'Google couldn’t renew the connection just now. Wait a moment and try again.')
}

/** End the connection at Google too. False when that couldn't be confirmed. */
export async function revoke(at: Google, token: string): Promise<boolean> {
  try {
    const { status, body } = await post(at, at.revoke, { token })
    return status === 200 || body.error === 'invalid_token'
  } catch {
    return false
  }
}
