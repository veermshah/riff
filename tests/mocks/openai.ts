// A stand-in for OpenAI's sign-in and Responses API, for tests and for trying
// the app without an account. It checks what Riff sends as strictly as the
// documentation asks for. Run it on its own with `node tests/mocks/openai.ts
// 4315`, start Riff with RIFF_DEV_OPENAI=http://127.0.0.1:4315, and change what
// it does with POST /__set.

import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type Answer =
  | { kind: 'text'; text: string }
  | { kind: 'error'; status: number; code?: string; param?: string; detail?: string }
  /** Fails after the stream has started. */
  | { kind: 'failed'; code: string }
  | { kind: 'incomplete'; reason: string }
  | { kind: 'refusal' }
  /** Hangs up in the middle. */
  | { kind: 'cut' }
  /** Starts and never finishes. */
  | { kind: 'hang' }

/** Any JSON that fits a schema, for when nobody said what to answer. */
export function sample(schema: Record<string, unknown>): unknown {
  if (Array.isArray(schema.enum)) return schema.enum.includes('keys') ? 'keys' : schema.enum[0]
  if (schema.type === 'object') return Object.fromEntries(Object.entries((schema.properties ?? {}) as Record<string, Record<string, unknown>>).map(([k, v]) => [k, sample(v)]))
  if (schema.type === 'array') return [sample(schema.items as Record<string, unknown>)]
  if (schema.type === 'integer') return 4
  if (schema.type === 'number') return 0.5
  if (schema.type === 'boolean') return true
  return 'C4'
}

const UNSUPPORTED = ['max_output_tokens', 'temperature', 'top_p', 'metadata', 'user', 'previous_response_id', 'prompt', 'truncation', 'background', 'conversation']

export class MockOpenAi {
  url = ''
  /** Answers to give, first to last; then samples of whatever is asked for. */
  answers: Answer[] = []
  /** What happens when the musician reaches the sign-in page. */
  signIn: 'allow' | 'deny' | 'no-plan' | 'wrong-state' | 'wrong-issuer' = 'allow'
  /** Bend the ID token. */
  idToken: Record<string, unknown> = {}
  badSignature = false
  refreshError: { status: number; error: string } | null = null
  refreshDelay = 0
  email = 'singer@example.com'
  subject = 'user-1'
  expiresIn = 3600
  models = [{ slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' }, { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' }, { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list' }]

  authorized: URLSearchParams[] = []
  asked: Record<string, unknown>[] = []
  refreshes = 0
  revoked: string[] = []

  private clients = new Set<string>()
  private codes = new Map<string, { clientId: string; challenge: string; redirect: string; nonce: string; plan: boolean }>()
  private access = new Set<string>()
  private refreshTokens = new Map<string, string>()
  private keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  private server = createServer((req, res) => void this.answer(req, res).catch((err) => { res.statusCode = 500; res.end(String(err)) }))

  async start(port = 0) {
    await new Promise<void>((r) => this.server.listen(port, '127.0.0.1', r))
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    return this
  }

  stop() {
    this.server.closeAllConnections()
    return new Promise<void>((r) => this.server.close(() => r()))
  }

  /** Every token handed out so far stops working for requests. */
  expireAccess() { this.access.clear() }
  /** As when the musician disconnects Riff in ChatGPT's settings. */
  disconnect() { this.access.clear(); this.refreshTokens.clear() }

  private jwt(claims: Record<string, unknown>) {
    const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
    const body = `${part({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${part(claims)}`
    return `${body}.${sign('RSA-SHA256', Buffer.from(this.badSignature ? `${body}x` : body), this.keys.privateKey).toString('base64url')}`
  }

  private issue(clientId: string) {
    const tokens = { access_token: `at_${randomUUID()}`, refresh_token: `rt_${randomUUID()}` }
    this.access.add(tokens.access_token)
    this.refreshTokens.set(tokens.refresh_token, clientId)
    return { ...tokens, token_type: 'Bearer', expires_in: this.expiresIn }
  }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, this.url)
    let raw = ''
    for await (const chunk of req) raw += chunk
    const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }

    if (url.pathname === '/__set') {
      Object.assign(this, JSON.parse(raw))
      return json(200, {})
    }
    if (url.pathname === '/__call') {
      ;(this as unknown as Record<string, () => void>)[raw]()
      return json(200, {})
    }
    if (url.pathname === '/__state') return json(200, { asked: this.asked, refreshes: this.refreshes, revoked: this.revoked, authorized: this.authorized.map((a) => Object.fromEntries(a)) })
    if (url.pathname === '/.well-known/openid-configuration') return json(200, { issuer: this.url, jwks_uri: `${this.url}/jwks`, revocation_endpoint: `${this.url}/api/accounts/oauth/revoke` })
    if (url.pathname === '/jwks') return json(200, { keys: [{ ...this.keys.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }] })
    if (url.pathname === '/api/accounts/authorize') return this.authorize(url.searchParams, res)
    if (url.pathname === '/api/accounts/oauth/token') return this.token(new URLSearchParams(raw), json)
    if (url.pathname === '/api/accounts/oauth/revoke') {
      const token = new URLSearchParams(raw).get('token')!
      this.revoked.push(token)
      this.refreshTokens.delete(token)
      res.end()
      return
    }

    const bearer = req.headers.authorization?.replace(/^Bearer /, '') ?? ''
    if (!this.access.has(bearer)) return json(401, { detail: 'Unauthorized' })
    if (url.pathname === '/v1/models') return json(200, { models: this.models })
    if (url.pathname === '/v1/responses' && req.method === 'POST') return this.respond(JSON.parse(raw), res, json)
    json(404, { error: { code: 'not_found' } })
  }

  private authorize(q: URLSearchParams, res: ServerResponse) {
    this.authorized.push(q)
    const first = q.get('client_id') === 'dynamic_agent_client'
    const ok = q.get('response_type') === 'code' && q.get('code_challenge_method') === 'S256' && q.get('resource') === 'https://api.openai.com/v1' &&
      /^urn:uuid:[0-9a-f-]{36}$/.test(q.get('ext_agent_host_id') ?? '') && /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(q.get('redirect_uri') ?? '') &&
      (first ? q.get('agent_name_hint') === 'Riff' : this.clients.has(q.get('client_id')!) && !q.has('agent_name_hint')) && !!q.get('state') && !!q.get('nonce')
    if (!ok) { res.statusCode = 400; return void res.end('bad authorize request') }
    const back = new URL(q.get('redirect_uri')!)
    back.searchParams.set('state', this.signIn === 'wrong-state' ? 'someone-elses' : q.get('state')!)
    if (this.signIn === 'wrong-issuer') back.searchParams.set('iss', 'https://evil.example')
    if (this.signIn === 'deny') back.searchParams.set('error', 'access_denied')
    else {
      const clientId = first ? `oaiapp_${randomUUID()}` : q.get('client_id')!
      this.clients.add(clientId)
      const code = randomUUID()
      this.codes.set(code, { clientId, challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')!, nonce: q.get('nonce')!, plan: this.signIn !== 'no-plan' })
      back.searchParams.set('code', code)
      if (first) back.searchParams.set('client_id', clientId)
    }
    res.writeHead(302, { Location: back.href })
    res.end()
  }

  private async token(form: URLSearchParams, json: (status: number, body: unknown) => void) {
    if (form.get('resource') !== 'https://api.openai.com/v1') return json(400, { error: 'invalid_target' })
    if (form.get('grant_type') === 'refresh_token') {
      this.refreshes++
      if (this.refreshDelay) await new Promise((r) => setTimeout(r, this.refreshDelay))
      if (this.refreshError) return json(this.refreshError.status, { error: this.refreshError.error })
      const clientId = this.refreshTokens.get(form.get('refresh_token')!)
      // Each one works once.
      if (!clientId || clientId !== form.get('client_id')) return json(400, { error: 'invalid_grant' })
      this.refreshTokens.delete(form.get('refresh_token')!)
      return json(200, this.issue(clientId))
    }
    const c = this.codes.get(form.get('code')!)
    this.codes.delete(form.get('code')!)
    if (!c || c.clientId !== form.get('client_id') || c.redirect !== form.get('redirect_uri') || c.challenge !== createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')) {
      return json(400, { error: 'invalid_grant' })
    }
    const now = Math.floor(Date.now() / 1000)
    json(200, {
      ...this.issue(c.clientId),
      scope: `openid email offline_access resource.invoke${c.plan ? ' chatgpt.tokens.use.direct' : ''}`,
      id_token: this.jwt({ iss: this.url, aud: c.clientId, sub: this.subject, email: this.email, nonce: c.nonce, iat: now, exp: now + 3600, ...this.idToken })
    })
  }

  private async respond(body: Record<string, unknown>, res: ServerResponse, json: (status: number, body: unknown) => void) {
    this.asked.push(body)
    const bad = (param: string) => json(400, { error: { code: 'subscription_sharing_unsupported_capability', param, message: `Unsupported: ${param}` } })
    if (body.store !== false || body.stream !== true || !Array.isArray(body.input)) return bad('store')
    const extra = UNSUPPORTED.find((k) => k in body)
    if (extra) return bad(extra)
    if (!this.models.some((m) => m.slug === body.model)) return json(404, { error: { code: 'model_not_found', message: 'No such model' } })

    const schema = (body.text as { format?: { schema?: Record<string, unknown> } } | undefined)?.format?.schema
    const a = this.answers.shift() ?? { kind: 'text', text: JSON.stringify(sample(schema ?? {})) }
    if (a.kind === 'error') return json(a.status, a.detail ? { detail: a.detail } : { error: { code: a.code, param: a.param, message: 'Mock error' } })

    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (type: string, rest: Record<string, unknown> = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`)
    send('response.created', { response: { status: 'in_progress' } })
    if (a.kind === 'failed') send('response.failed', { response: { status: 'failed', error: { code: a.code, message: 'Mock failure' } } })
    else if (a.kind === 'incomplete') send('response.incomplete', { response: { status: 'incomplete', incomplete_details: { reason: a.reason } } })
    else if (a.kind === 'refusal') { send('response.refusal.delta', { delta: "I can't" }); send('response.completed', { response: { status: 'completed' } }) }
    else {
      const text = a.kind === 'text' ? a.text : '{"message": "Here '
      // Small uneven pieces, cut without regard for characters or events.
      for (let i = 0; i < text.length; i += 700) send('response.output_text.delta', { delta: text.slice(i, i + 700) })
      if (a.kind === 'hang') return
      if (a.kind === 'cut') return void setTimeout(() => res.destroy(), 20)
      send('response.completed', { response: { status: 'completed' } })
    }
    res.end()
  }
}

if (process.argv[1]?.endsWith('mocks/openai.ts')) void new MockOpenAi().start(Number(process.argv[2] ?? 4315)).then((m) => console.log(m.url))
