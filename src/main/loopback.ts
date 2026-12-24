// A sign-in through the system browser, answered on a port of this computer
// that only this computer can reach. Shared by every service that signs in
// this way; what the answer is worth is up to each of them.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** An error whose message is meant for the musician. */
type Fail = (message: string, kind: 'failed' | 'cancelled') => Error

export const random = () => randomBytes(32).toString('base64url')
export const challenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url')
export const same = (a: string, b: string) => {
  const hash = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(hash(a), hash(b))
}

const html = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** What the browser shows at the end. Plain page, no scripts, nothing loaded from elsewhere. */
function page(res: ServerResponse, status: number, title: string, text: string) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'close'
  })
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Riff</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3efe6;color:#07558e;font:17px/1.5 'Courier New',monospace}main{max-width:32em;padding:32px;border:2px solid #0a6db3;border-radius:9px;margin:16px}h1{margin:0 0 12px;color:#4a2c92;font:400 34px/1.1 'Cooper Black',Georgia,serif}p{margin:0}</style>
<main><h1>${html(title)}</h1><p>${html(text)}</p></main></html>`)
}

export interface Loopback<T> {
  /** The service's name, for the messages. */
  who: string
  /** Where on this computer the browser comes back to. */
  path: string
  state: string
  /** The service's sign-in page, given the address to come back to. */
  address: (redirect: string) => string
  /** Turn the answer into a sign-in. Throw an error made for the musician when it isn't one. */
  finish: (answer: URLSearchParams, redirect: string) => Promise<T>
  fail: Fail
  /** True for errors whose message may be shown. */
  known: (err: unknown) => boolean
  open: (url: string) => Promise<void>
  signal?: AbortSignal
  timeout: number
}

/** Send the musician to a sign-in page and wait for them to come back. */
export async function viaBrowser<T>({ who, path, state, address, finish, fail, known, open, signal, timeout }: Loopback<T>): Promise<T> {
  const server = createServer({ requestTimeout: 10_000, maxHeaderSize: 16_384 })
  await new Promise<void>((resolve, reject) => {
    server.once('error', () => reject(fail(`Riff couldn't open the page ${who} answers to. Restart Riff and try again.`, 'failed')))
    server.listen(0, '127.0.0.1', resolve)
  })
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`
  const redirect = `http://${host}${path}`

  let stop: (err: Error) => void = () => {}
  const cancelled = () => stop(fail('', 'cancelled'))
  const timer = setTimeout(() => stop(fail('Nobody finished signing in, so Riff stopped waiting. Try again.', 'failed')), timeout)
  try {
    const finished = new Promise<T>((resolve, reject) => {
      stop = reject
      let used = false
      server.on('request', (req, res) => {
        const url = URL.parse(req.url ?? '', `http://${host}`)
        // A web page can point a name of its own at this computer, but can't fake the Host header.
        if (req.method !== 'GET' || req.headers.host !== host || url?.pathname !== path) return page(res, 404, 'Nothing here', 'This page is only used while you sign in to Riff.')
        // Any web page can knock here. Only the answer to this sign-in counts, and a wrong one doesn't end it.
        if (!same(url.searchParams.get('state') ?? '', state)) return page(res, 400, 'Not signed in', "This answer doesn't match the sign-in Riff is waiting for, so it was ignored. Go back to Riff and try again.")
        if (used) return page(res, 410, 'Already used', 'This sign-in has already been answered. You can close this tab.')
        used = true
        finish(url.searchParams, redirect).then(
          (done) => {
            page(res, 200, "You're signed in", 'You can close this tab and go back to Riff.')
            resolve(done)
          },
          (err: unknown) => {
            const e = known(err) ? (err as Error) : fail('Something went wrong while signing in. Try again.', 'failed')
            page(res, 400, 'Not signed in', e.message)
            reject(e)
          }
        )
      })
    })
    signal?.addEventListener('abort', cancelled, { once: true })
    if (signal?.aborted) cancelled()
    else await open(address(redirect)).catch(() => stop(fail("Riff couldn't open your browser. Set a default browser on this computer and try again.", 'failed')))
    return await finished
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancelled)
    // Let the last page reach the browser, then shut the door.
    server.close()
    setTimeout(() => server.closeAllConnections(), 500).unref()
  }
}
