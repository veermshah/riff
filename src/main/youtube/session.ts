import { app, net, shell } from 'electron'
import { explainYouTube, readClient } from '@shared/youtube'
import { readSecret, writeSecret } from '../secrets'
import { OFFLINE, YouTubeError, connect as signIn, google, refresh, revoke, type Client, type Tokens } from './google'

// The connection to one YouTube channel, kept in one file on this computer,
// encrypted when the system can. It never leaves the main process.

interface Saved {
  client: Client | null
  tokens: Tokens | null
}

const SECRET = 'youtube'
/** Renew this long before a token runs out. */
const EARLY = 2 * 60_000

// Chromium's network stack knows about the system's proxy and certificates.
const web = ((input: string, init?: RequestInit) => net.fetch(input, init)) as typeof fetch
/** A stand-in for Google on this computer, for tests. Never in a packaged app. */
const mock = !app.isPackaged && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.RIFF_DEV_GOOGLE ?? '') ? process.env.RIFF_DEV_GOOGLE! : null
export const at = google(web, mock)

const load = (): Saved => {
  const s = readSecret<Partial<Saved>>(SECRET)
  return { client: s?.client ?? null, tokens: s?.tokens ?? null }
}
const save = (s: Saved) => writeSecret(SECRET, s)

export const hasClient = () => !!load().client
export const isConnected = () => !!load().tokens

/** Keep the person's Google client. A different one can't use the old connection. */
export function setClient(raw: unknown) {
  const c = readClient(raw)
  if ('wrong' in c) throw new YouTubeError('setup', c.wrong)
  const before = load()
  save({ client: c, tokens: before.client?.id === c.id ? before.tokens : null })
}

let attempt: AbortController | null = null
export const cancelConnect = () => attempt?.abort()

export async function connect() {
  const { client } = load()
  if (!client) throw new YouTubeError('setup', 'Set up your Google client first.')
  attempt?.abort()
  const mine = new AbortController()
  attempt = mine
  try {
    const tokens = await signIn(at, client, (url) => shell.openExternal(url), mine.signal)
    if (mine.signal.aborted) throw new YouTubeError('cancelled', '')
    save({ client, tokens })
  } finally {
    if (attempt === mine) attempt = null
  }
}

export async function disconnect(all = false): Promise<boolean> {
  attempt?.abort()
  const { client, tokens } = load()
  // Gone from this computer first, whatever Google says.
  if (all) writeSecret(SECRET, null)
  else save({ client, tokens: null })
  return tokens ? revoke(at, tokens.refresh) : true
}

let renewing: Promise<Tokens> | null = null

/** A token that works now. `stale` is one that Google just refused. */
export async function token(stale?: string): Promise<string> {
  const { client, tokens } = load()
  if (!client) throw new YouTubeError('setup', 'Set up your Google client first.')
  if (!tokens) throw new YouTubeError('signed-out', 'Connect your YouTube channel first.')
  if (tokens.access !== stale && tokens.expires - EARLY > Date.now()) return tokens.access
  renewing ??= refresh(at, client, tokens).then(
    (fresh) => {
      // They may have disconnected in the meantime.
      if (load().tokens?.refresh === tokens.refresh) save({ client, tokens: fresh })
      return fresh
    },
    (err) => {
      if (err instanceof YouTubeError && err.problem === 'expired' && load().tokens?.refresh === tokens.refresh) save({ client, tokens: null })
      throw err
    }
  ).finally(() => { renewing = null })
  return (await renewing).access
}

/** One request to YouTube with a valid token; renews it once if Google asks for that. */
export async function ask(url: string, init: RequestInit & { signal?: AbortSignal; timeout?: number } = {}): Promise<Response> {
  const { timeout = 30_000, headers, signal, ...rest } = init
  let access = await token()
  for (let again = false; ; again = true) {
    let res: Response
    try {
      res = await at.fetch(url, { redirect: 'error', ...rest, headers: { ...headers, Authorization: `Bearer ${access}` }, signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]) })
    } catch {
      if (signal?.aborted) throw new YouTubeError('cancelled', '')
      throw new YouTubeError('offline', OFFLINE)
    }
    if (res.status !== 401 || again) return res
    access = await token(access)
  }
}

export async function refused(res: Response): Promise<YouTubeError> {
  const { problem, error } = explainYouTube(res.status, await res.json().catch(() => null))
  return new YouTubeError(problem, error)
}

/** A read from the Data API. */
export async function get(path: string): Promise<unknown> {
  const res = await ask(`${at.api}/${path}`)
  if (!res.ok) throw await refused(res)
  return res.json().catch(() => null)
}
