// The sign-in itself: OAuth with PKCE through the system browser, answered on
// a port of this computer that only this computer can reach.
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in

import { createPublicKey, verify } from 'node:crypto'
import { challenge, random, same, viaBrowser } from '../loopback'

export interface Endpoints {
  issuer: string
  authorize: string
  token: string
  discovery: string
  api: string
  /** How to get there. The app passes its own, which knows about proxies. */
  fetch: typeof fetch
}

export const endpoints = (web: typeof fetch = fetch, auth = 'https://auth.openai.com', api = 'https://api.openai.com/v1'): Endpoints => ({
  issuer: auth,
  authorize: `${auth}/api/accounts/authorize`,
  token: `${auth}/api/accounts/oauth/token`,
  discovery: `${auth}/.well-known/openid-configuration`,
  api,
  fetch: web
})

/** What the tokens are for; not where requests go. */
const RESOURCE = 'https://api.openai.com/v1'
const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
// No `profile`: Riff has no use for a name or picture.
const SCOPES = `openid email offline_access resource.invoke ${PLAN_SCOPE}`
const NEW_CLIENT = 'dynamic_agent_client'
const CALLBACK = '/auth/callback'
/** OpenAI asks apps to allow at least this long. */
const PATIENCE = 10 * 60_000
/** Computer clocks are often a little off. */
const CLOCK_SLACK = 300

/** An account that has allowed Riff. The client id belongs to that account and is used again next time. */
export interface Registration {
  clientId: string
  subject: string
  email: string
  /** The last sign-in went through without permission to use the plan, so ask for it plainly. */
  askAgain?: boolean
}

export interface Tokens {
  access: string
  refresh: string
  /** Milliseconds since 1970. */
  expires: number
}

/** `kind` says what to do: 'signed-out' means the tokens are worthless, 'unknown-client' that the registration is too. */
export class AuthError extends Error {
  constructor(message: string, readonly kind: 'failed' | 'cancelled' | 'signed-out' | 'unknown-client' = 'failed', readonly registration?: Registration) {
    super(message)
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const OFFLINE = "Couldn't reach ChatGPT. Check your internet connection and try again."

async function request(at: Endpoints, url: string, form?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const res = await at.fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      ...(form ? { method: 'POST', body: new URLSearchParams(form), headers: { Accept: 'application/json' } } : {})
    })
    const body: unknown = await res.json().catch(() => null)
    return { status: res.status, body: body && typeof body === 'object' ? (body as Record<string, unknown>) : {} }
  } catch {
    throw new AuthError(OFFLINE)
  }
}

const errorCode = ({ error }: Record<string, unknown>) => (error && typeof error === 'object' ? str((error as Record<string, unknown>).code) : str(error))

function readTokens(body: Record<string, unknown>): Tokens {
  const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600
  const tokens = { access: str(body.access_token), refresh: str(body.refresh_token), expires: Date.now() + seconds * 1000 }
  if (!tokens.access || !tokens.refresh || str(body.token_type).toLowerCase() !== 'bearer') throw new AuthError('ChatGPT sent back an incomplete sign-in. Try again.')
  return tokens
}

const DEAD = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'])

/** Trade the refresh token for new tokens. The old one stops working, so never run two at once. */
export async function refresh(at: Endpoints, clientId: string, token: string): Promise<Tokens> {
  const { status, body } = await request(at, at.token, { grant_type: 'refresh_token', client_id: clientId, refresh_token: token, resource: RESOURCE })
  if (status === 200) return readTokens(body)
  const code = errorCode(body)
  if (DEAD.has(code)) throw new AuthError('Your ChatGPT sign-in has ended. Sign in again in Settings.', 'signed-out')
  if (code === 'invalid_client') throw new AuthError('ChatGPT no longer recognises this copy of Riff. Sign in again in Settings.', 'unknown-client')
  throw new AuthError("ChatGPT couldn't renew your sign-in just now. Wait a moment and try again.")
}

/** End the session at OpenAI. False when it couldn't be confirmed. */
export async function revoke(at: Endpoints, clientId: string, token: string, wait = 800): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((r) => setTimeout(r, wait * i))
    try {
      const url = str((await request(at, at.discovery)).body.revocation_endpoint)
      // The token only ever goes to the place that issued it.
      if (!url.startsWith(`${at.issuer}/`)) return false
      const { status } = await request(at, url, { token, token_type_hint: 'refresh_token', client_id: clientId })
      if (status === 200) return true
      if (status < 500) return false
    } catch {
      /* no connection: worth another try */
    }
  }
  return false
}

// ---------------------------------------------------------------------------
// Who signed in
// ---------------------------------------------------------------------------

type Key = JsonWebKey & { kid?: string }

/** Check an ID token's signature and claims. Throws when anything is off. */
export function verifyIdToken(jwt: string, want: { issuer: string; clientId: string; nonce: string; keys: Key[] }, now = Date.now() / 1000): { subject: string; email: string } {
  const bad = (why: string) => new AuthError(`Riff couldn't verify the sign-in (${why}). Try again.`)
  const [head, payload, signature, ...rest] = jwt.split('.')
  if (!head || !payload || !signature || rest.length) throw bad('unreadable token')
  const parse = (part: string) => {
    try {
      const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString())
      if (v && typeof v === 'object') return v as Record<string, unknown>
    } catch {
      /* reported below */
    }
    throw bad('unreadable token')
  }
  const header = parse(head)
  // Only the one method OpenAI signs with; never what the token asks for.
  if (header.alg !== 'RS256') throw bad('wrong signature type')
  const key = want.keys.find((k) => k.kty === 'RSA' && k.kid === header.kid)
  if (!key) throw bad('unknown key')
  if (!verify('RSA-SHA256', Buffer.from(`${head}.${payload}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(signature, 'base64url'))) throw bad('wrong signature')

  const c = parse(payload)
  const audience = Array.isArray(c.aud) ? c.aud : [c.aud]
  if (c.iss !== want.issuer) throw bad('wrong issuer')
  if (!audience.includes(want.clientId) || (audience.length > 1 && c.azp !== want.clientId)) throw bad('meant for another app')
  if (typeof c.exp !== 'number' || c.exp + CLOCK_SLACK < now) throw bad('expired; check that your computer’s clock is right')
  if (typeof c.nbf === 'number' && c.nbf - CLOCK_SLACK > now) throw bad('not valid yet; check that your computer’s clock is right')
  if (!same(str(c.nonce), want.nonce)) throw bad('it answers a different request')
  if (!str(c.sub)) throw bad('no account')
  return { subject: str(c.sub), email: str(c.email).slice(0, 200) }
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

export interface SignIn {
  at: Endpoints
  hostId: string
  /** Sign in to this account again; leave out for a new one. */
  account?: Registration
  /** Show a web page in the musician's browser. */
  open: (url: string) => Promise<void>
  signal?: AbortSignal
  timeout?: number
}

/** Send the musician to ChatGPT and wait for them to come back signed in. */
export async function signIn({ at, hostId, account, open, signal, timeout = PATIENCE }: SignIn): Promise<{ registration: Registration; tokens: Tokens }> {
  // Fresh for every attempt, and never written down.
  const [state, nonce, verifier] = [random(), random(), random()]
  return viaBrowser({
    who: 'ChatGPT', path: CALLBACK, state, finish, open, signal, timeout,
    fail: (message, kind) => new AuthError(message, kind),
    known: (err) => err instanceof AuthError,
    address: (redirect) => `${at.authorize}?${new URLSearchParams({
      client_id: account?.clientId ?? NEW_CLIENT,
      ...(account ? { login_hint: account.email } : { agent_name_hint: 'Riff' }),
      ...(account?.askAgain ? { prompt: 'consent' } : {}),
      ext_agent_host_id: hostId,
      response_type: 'code',
      redirect_uri: redirect,
      scope: SCOPES,
      resource: RESOURCE,
      state,
      nonce,
      code_challenge: challenge(verifier),
      code_challenge_method: 'S256'
    })}`
  })

  async function finish(q: URLSearchParams, redirect: string) {
    if (q.has('iss') && q.get('iss') !== at.issuer) throw new AuthError('The answer came from somewhere other than ChatGPT, so it was ignored. Try again.')
    const error = q.get('error')
    if (error === 'access_denied') throw new AuthError("You didn't allow it, so nothing was connected.")
    if (error) throw new AuthError(`ChatGPT couldn't sign you in (${error.replace(/[^\w-]/g, '').slice(0, 60)}). Try again.`)
    const issued = q.get('client_id')
    if (account && issued && issued !== account.clientId) throw new AuthError('ChatGPT answered for a different account. Choose “Use a different account” instead.')
    const clientId = account?.clientId ?? issued
    const code = q.get('code')
    if (!code || !clientId || clientId === NEW_CLIENT) throw new AuthError('ChatGPT sent back an incomplete sign-in. Try again.')

    const { status, body } = await request(at, at.token, { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource: RESOURCE })
    if (status !== 200) throw new AuthError(`ChatGPT didn't accept the sign-in (${errorCode(body).replace(/[^\w-]/g, '').slice(0, 60) || status}). Try again.`)
    const jwks = str((await request(at, at.discovery)).body.jwks_uri)
    if (!jwks.startsWith(`${at.issuer}/`)) throw new AuthError("Riff couldn't verify the sign-in. Try again.")
    const { keys } = (await request(at, jwks)).body
    const who = verifyIdToken(str(body.id_token), { issuer: at.issuer, clientId, nonce, keys: Array.isArray(keys) ? (keys as Key[]) : [] })
    if (account && who.subject !== account.subject) throw new AuthError('That was a different ChatGPT account. Choose “Use a different account” to switch.')
    const registration = { clientId, ...who }
    // Left out means everything asked for was granted.
    if (typeof body.scope === 'string' && !body.scope.split(' ').includes(PLAN_SCOPE)) {
      throw new AuthError("You signed in, but didn't let Riff use your ChatGPT plan, so it can't write for you yet. Try again and leave that permission on, or use an API key.", 'failed', { ...registration, askAgain: true })
    }
    return { registration, tokens: readTokens(body) }
  }
}
