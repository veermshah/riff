import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// A stand-in for Google's sign-in and YouTube's API, strict about what the real
// ones are strict about. Tests set the switches below to make things go wrong.

export const CLIENT = { id: '123-abc.apps.googleusercontent.com', secret: 'GOCSPX-not-a-real-secret' }
const SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly'

interface Upload { total: number; got: Buffer[]; size: number; resource: { snippet: { title: string }; status: { privacyStatus?: string; containsSyntheticMedia?: boolean } }; id: string }

export class MockGoogle {
  url = ''
  /** What the person does on Google's page. */
  consent: 'allow' | 'deny' | 'one-box' = 'allow'
  /** The refresh token no longer works. */
  ended = false
  /** Answers every API call with this reason. */
  refuse: { status: number; reason: string } | null = null
  /** Cut the connection in the middle of a piece, this many times. */
  drops = 0
  /** Take the piece but cut the connection before saying so. */
  losesAnswers = 0
  /** Take the piece, then object as if it came twice, this many times. */
  mixups = 0
  /** Refuse every piece. */
  never = false
  /** Answer pieces with a server error, this many times. */
  hiccups = 0
  /** Forget running uploads, once. */
  forgets = false
  /** Milliseconds per piece, to see progress. */
  slow = 0
  noChannel = false
  seen: { path: string; auth?: string; body?: string }[] = []
  videos: { id: string; bytes: Buffer; resource: Upload['resource'] }[] = []
  revoked: string[] = []
  private codes = new Map<string, { challenge: string; redirect: string }>()
  private access = new Set<string>()
  private uploads = new Map<string, Upload>()
  private server!: Server

  async start(port = 0) {
    this.server = createServer((req, res) => void this.answer(req, res).catch(() => res.destroy()))
    await new Promise<void>((r) => this.server.listen(port, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }
  stop() {
    this.server.closeAllConnections()
    return new Promise<void>((r) => this.server.close(() => r()))
  }
  /** Every token so far stops working, as after an hour. */
  expireTokens() { this.access.clear() }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, this.url)
    const json = (status: number, body: unknown, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(body)) }
    const error = (status: number, reason: string) => json(status, { error: { code: status, message: reason, errors: [{ reason, domain: 'youtube' }] } })

    if (url.pathname === '/o/oauth2/v2/auth') {
      const q = url.searchParams
      const back = new URL(q.get('redirect_uri')!)
      const good = q.get('client_id') === CLIENT.id && back.hostname === '127.0.0.1' && q.get('response_type') === 'code' && q.get('code_challenge_method') === 'S256' && q.get('scope') === SCOPES && q.get('state')
      if (!good) { res.writeHead(400); return void res.end('bad request') }
      if (this.consent === 'deny') back.searchParams.set('error', 'access_denied')
      else {
        const code = randomBytes(8).toString('hex')
        this.codes.set(code, { challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')! })
        back.searchParams.set('code', code)
      }
      back.searchParams.set('state', q.get('state')!)
      res.writeHead(302, { Location: back.href })
      return void res.end()
    }

    if (url.pathname.startsWith('/upload/') && req.method === 'PUT') return this.piece(req, res, url, json, error)
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString()
    this.seen.push({ path: req.url!, auth: req.headers.authorization, body })

    if (url.pathname === '/token') {
      const f = new URLSearchParams(body)
      if (f.get('client_id') !== CLIENT.id || f.get('client_secret') !== CLIENT.secret) return json(401, { error: 'invalid_client' })
      const access_token = `ya29.${randomBytes(8).toString('hex')}`
      if (f.get('grant_type') === 'refresh_token') {
        if (this.ended || f.get('refresh_token') !== '1//refresh') return json(400, { error: 'invalid_grant' })
        this.access.add(access_token)
        return json(200, { access_token, expires_in: 3599, token_type: 'Bearer', scope: SCOPES })
      }
      const code = this.codes.get(f.get('code') ?? '')
      this.codes.delete(f.get('code') ?? '')
      if (!code || code.redirect !== f.get('redirect_uri') || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== code.challenge) return json(400, { error: 'invalid_grant' })
      this.access.add(access_token)
      this.ended = false
      return json(200, { access_token, expires_in: 3599, token_type: 'Bearer', refresh_token: '1//refresh', scope: this.consent === 'one-box' ? SCOPES.split(' ')[0] : SCOPES })
    }
    if (url.pathname === '/revoke') {
      this.revoked.push(new URLSearchParams(body).get('token')!)
      return json(200, {})
    }

    if (!this.access.has((req.headers.authorization ?? '').replace('Bearer ', ''))) return error(401, 'authError')
    if (this.refuse) return error(this.refuse.status, this.refuse.reason)
    if (url.pathname === '/youtube/v3/channels') {
      return json(200, this.noChannel ? { pageInfo: { totalResults: 0 } } : { items: [{ id: 'UCmock', snippet: { title: 'Ann Lee' }, statistics: { subscriberCount: '1234', hiddenSubscriberCount: false, viewCount: '56789', videoCount: '7' } }] })
    }
    if (url.pathname === '/youtube/v3/videos') {
      const ids = url.searchParams.get('id')!.split(',')
      return json(200, { items: this.videos.filter((v) => ids.includes(v.id)).map((v) => ({ id: v.id, snippet: { title: v.resource.snippet.title }, status: { privacyStatus: v.resource.status.privacyStatus }, statistics: { viewCount: '42', likeCount: '5', commentCount: '1' } })) })
    }
    if (url.pathname === '/upload/youtube/v3/videos' && url.searchParams.get('uploadType') === 'resumable') {
      const id = randomBytes(6).toString('hex')
      this.uploads.set(id, { total: Number(req.headers['x-upload-content-length']), got: [], size: 0, resource: JSON.parse(body) as Upload['resource'], id: '' })
      return json(200, {}, { Location: `${this.url}/upload/youtube/v3/videos?uploadType=resumable&upload_id=${id}` })
    }
    json(404, { error: { code: 404 } })
  }

  private async piece(req: IncomingMessage, res: ServerResponse, url: URL, json: (s: number, b: unknown, h?: object) => void, error: (s: number, r: string) => void) {
    this.seen.push({ path: req.url!, auth: req.headers.authorization, body: String(req.headers['content-range']) })
    if (this.forgets) { this.forgets = false; this.uploads.clear() }
    const u = this.uploads.get(url.searchParams.get('upload_id') ?? '')
    if (!u) { req.resume(); return error(404, 'notFound') }
    if (!this.access.has((req.headers.authorization ?? '').replace('Bearer ', ''))) { req.resume(); return error(401, 'authError') }
    const range = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(String(req.headers['content-range']))
    if (!range || Number(range[3]) !== u.total) { req.resume(); return error(400, 'badRequest') }
    const finish = () => {
      if (!u.id) {
        u.id = randomBytes(8).toString('base64url')
        this.videos.push({ id: u.id, bytes: Buffer.concat(u.got), resource: u.resource })
      }
      json(201, { id: u.id, status: u.resource.status })
    }
    const goOn = () => { res.writeHead(308, u.size ? { Range: `bytes=0-${u.size - 1}` } : {}); res.end() }
    if (range[1] === undefined) { req.resume(); return u.size === u.total ? finish() : goOn() }

    if (this.hiccups > 0) { this.hiccups--; req.resume(); return error(503, 'backendError') }
    if (Number(range[1]) !== u.size) { req.resume(); return error(400, 'badRequest') }
    const cut = this.drops > 0 ? ((this.drops--), 100_000) : Infinity
    let here = 0
    for await (const c of req) {
      u.got.push(c as Buffer)
      u.size += (c as Buffer).length
      here += (c as Buffer).length
      if (here > cut) return void req.socket.destroy()
    }
    if (this.never || this.mixups > 0) { this.mixups--; if (this.never) { u.got = []; u.size = 0 } return error(400, 'badRequest') }
    if (this.slow) await new Promise((r) => setTimeout(r, this.slow))
    if (this.losesAnswers > 0) { this.losesAnswers--; return void req.socket.destroy() }
    // Anything but the last piece has to be a multiple of 256 KB.
    if (u.size === u.total) return finish()
    if (here % (256 * 1024)) return error(400, 'badRequest')
    goOn()
  }
}
