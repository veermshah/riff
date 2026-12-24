import { describe, expect, it } from 'vitest'
import { accountClient, AccountError, accountThrough, answerAccount, type AccountApi } from '@shared/account'
import { ACCOUNT, accountHosts, accountsOn, type AccountConfig } from '@shared/accountConfig'

const config: AccountConfig = { authUrl: 'https://auth.test/neondb/auth', dataUrl: 'https://data.test/rest/v1', origin: 'https://riff.test' }
const jwt = (iat: number, exp: number, n = 0) => `h.${btoa(JSON.stringify({ iat, exp, n, sub: 'u1' }))}.s`

interface Call { method: string; path: string; headers: Record<string, string>; body: Record<string, unknown> | null }
type Answer = { status?: number; body?: unknown; cookies?: string[] } | 'down'

/** A server that answers from a table, and remembers what it was asked. */
function server(answers: Record<string, Answer | ((c: Call) => Answer)>) {
  const calls: Call[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    const path = url.replace(config.authUrl, '').replace(config.dataUrl, '')
    const call: Call = { method: init.method!, path, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : null }
    calls.push(call)
    const key = Object.keys(answers).find((k) => `${call.method} ${path}`.startsWith(k))
    const found = key ? answers[key] : { status: 404, body: {} }
    const a = typeof found === 'function' ? found(call) : found
    if (a === 'down') throw new TypeError('fetch failed')
    const headers = new Headers({ 'content-type': 'application/json' })
    for (const c of a.cookies ?? []) headers.append('set-cookie', c)
    return new Response(a.status === 204 ? null : JSON.stringify(a.body ?? null), { status: a.status ?? 200, headers })
  }) as unknown as typeof globalThis.fetch
  return { calls, fetch }
}

const user = { id: 'u1', email: 'riff-test@example.com' }
const SESSION = '__Secure-neon-auth.session_token'
const signsIn: Answer = { body: { token: 'opaque', user }, cookies: [`${SESSION}=abc.def; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`, 'other=1; Path=/'] }

function desktop(answers: Parameters<typeof server>[0]) {
  const s = server({ 'GET /token': { body: { token: jwt(100, 1000) } }, 'POST /sign-in/email': signsIn, ...answers })
  let cookie: string | null = null
  let time = 0
  const client = accountClient({ config, fetch: s.fetch, jar: { get: () => cookie, set: (c) => { cookie = c } }, now: () => time })
  return { ...s, client, cookie: () => cookie, setCookie: (c: string | null) => { cookie = c }, wait: (ms: number) => { time += ms } }
}

const trouble = (p: Promise<unknown>) => p.then(() => 'none', (e: AccountError) => e.trouble)

describe('signing in on the desktop', () => {
  it('keeps the session itself and sends it only to the sign-in server', async () => {
    const d = desktop({ 'GET /songs': { body: [] } })
    expect(await d.client.signIn(user.email, 'password-1')).toEqual(user)
    expect(d.cookie()).toBe(`${SESSION}=abc.def`)
    await d.client.heads('u1', 'songs')
    const [signIn, token, songs] = d.calls
    expect(signIn.headers.origin).toBe(config.origin)
    expect(token.headers.cookie).toBe(`${SESSION}=abc.def`)
    expect(songs.headers.cookie).toBeUndefined()
    expect(songs.headers.authorization).toBe(`Bearer ${jwt(100, 1000)}`)
  })

  it('confirms an address with a code, then signs in', async () => {
    const d = desktop({ 'POST /sign-up/email': { body: { token: null, user } }, 'POST /email-otp/verify-email': (c) => (c.body!.otp === '123456' ? { body: { status: true } } : { status: 400, body: { code: 'INVALID_OTP' } }) })
    await d.client.signUp(user.email, 'password-1')
    expect(await trouble(d.client.confirm(user.email, '000000', 'password-1'))).toBe('code')
    expect(await d.client.confirm(user.email, '123456', 'password-1')).toEqual(user)
  })

  it('sets a new password with a code', async () => {
    const d = desktop({ 'POST /email-otp/request-password-reset': { body: { success: true } }, 'POST /email-otp/reset-password': { body: { success: true } } })
    await d.client.forgot(user.email)
    expect(await d.client.reset(user.email, '123456', 'password-2')).toEqual(user)
    expect(d.calls.find((c) => c.path === '/email-otp/reset-password')!.body).toEqual({ email: user.email, otp: '123456', password: 'password-2' })
  })

  it('signs the other computers out after a new password, and minds nothing if that fails', async () => {
    for (const answer of [{ body: { status: true } }, { status: 500 }] as Answer[]) {
      const d = desktop({ 'POST /email-otp/reset-password': { body: { success: true } }, 'POST /revoke-other-sessions': answer })
      expect(await d.client.reset(user.email, '123456', 'password-2')).toEqual(user)
      expect(d.calls.map((c) => c.path).slice(-3)).toEqual(['/sign-in/email', '/token', '/revoke-other-sessions'])
    }
  })

  it('asks for one pass at a time, reuses it, and renews it before it runs out', async () => {
    let n = 0
    const d = desktop({ 'GET /token': () => ({ body: { token: jwt(100, 1000, ++n) } }), 'GET /songs': { body: [] } })
    d.setCookie(`${SESSION}=x`)
    await Promise.all([d.client.heads('u1', 'songs'), d.client.heads('u1', 'songs'), d.client.heads('u1', 'songs')])
    expect(n).toBe(1)
    d.wait(800_000)
    await d.client.heads('u1', 'songs')
    expect(n).toBe(1)
    d.wait(60_000)
    await d.client.heads('u1', 'songs')
    expect(n).toBe(2)
  })

  it('tries once more with a fresh pass, then says you are signed out', async () => {
    let n = 0
    const d = desktop({ 'GET /token': () => ({ body: { token: jwt(100, 1000, ++n) } }), 'GET /songs': { status: 401, body: { code: 'PGRST301' } } })
    d.setCookie(`${SESSION}=x`)
    expect(await trouble(d.client.heads('u1', 'songs'))).toBe('signed-out')
    expect(n).toBe(2)
  })

  it('is signed out here even when the server cannot be told', async () => {
    const d = desktop({ 'POST /sign-out': 'down' })
    await d.client.signIn(user.email, 'password-1')
    await d.client.signOut()
    expect(d.cookie()).toBeNull()
    expect(await d.client.me()).toBeNull()
  })

  it('does not bring back a session that ended while an answer was on its way', async () => {
    let answer = () => {}
    const d = desktop({})
    await d.client.signIn(user.email, 'password-1')
    const slow: typeof fetch = (async (url: string) => {
      if (url.endsWith('/get-session')) await new Promise<void>((go) => { answer = go })
      return url.endsWith('/get-session')
        ? new Response(JSON.stringify({ user }), { headers: { 'set-cookie': `${SESSION}=renewed; Path=/` } })
        : new Response('{}', { status: 200, headers: { 'set-cookie': `${SESSION}=; Max-Age=0; Path=/` } })
    }) as unknown as typeof fetch
    let cookie: string | null = d.cookie()
    const client = accountClient({ config, fetch: slow, jar: { get: () => cookie, set: (c) => { cookie = c } } })
    const asking = client.me()
    await new Promise((r) => setTimeout(r))
    await client.signOut()
    answer()
    await asking
    expect(cookie).toBeNull()
  })

  it('tells trouble apart', async () => {
    const said = (status: number, code: string) => desktop({ 'POST /sign-in/email': { status, body: { code } } }).client.signIn(user.email, 'x')
    expect(await trouble(said(401, 'INVALID_EMAIL_OR_PASSWORD'))).toBe('credentials')
    expect(await trouble(said(403, 'EMAIL_NOT_VERIFIED'))).toBe('unconfirmed')
    expect(await trouble(said(429, ''))).toBe('input')
    expect(await trouble(said(502, ''))).toBe('server')
    expect(await trouble(desktop({ 'POST /sign-in/email': 'down' }).client.signIn(user.email, 'x'))).toBe('offline')
    // Nobody should have to read a code or an address.
    await expect(said(500, 'SOMETHING_ODD')).rejects.toThrow(/^Your account is having trouble/)
  })
})

describe('songs in the account', () => {
  const signedIn = (answers: Parameters<typeof server>[0]) => { const d = desktop(answers); d.setCookie(`${SESSION}=x`); return d }

  it('writes only over the revision it knows', async () => {
    const d = signedIn({ 'PATCH /songs?id=eq.a%26b%2Cc&revision=eq.3': { body: [{ revision: 4 }] }, 'PATCH /songs?id=eq.a%26b%2Cc&revision=eq.2': { body: [] }, 'POST /songs': { status: 409, body: { code: '23505' } } })
    const item = { title: 'T', data: { v: 1, device: 'MacBook' } }
    expect(await d.client.write('u1', 'songs', 'a&b,c', 3, item)).toBe(4)
    expect(d.calls.at(-1)!.body).toEqual({ title: 'T', data: item.data, device: 'MacBook' })
    expect(await d.client.write('u1', 'songs', 'a&b,c', 2, item)).toBeNull()
    expect(await d.client.write('u1', 'songs', 'a&b,c', null, item)).toBeNull()
    await d.client.write('u1', 'songs', 'a&b,c', 3, null)
    expect(d.calls.at(-1)!.body).toEqual({ data: null })
  })

  it('reads long lists a page at a time', async () => {
    const all = Array.from({ length: 1500 }, (_, i) => ({ id: `s${i}`, revision: 1, deleted_at: i ? null : 'x' }))
    const d = signedIn({ 'GET /songs': (c) => ({ body: all.slice(+/offset=(\d+)/.exec(c.path)![1]).slice(0, 1000) }) })
    const heads = await d.client.heads('u1', 'songs')
    expect(heads).toHaveLength(1500)
    expect(heads.slice(0, 2).map((h) => h.deleted)).toEqual([true, false])
  })

  it('knows a song that is too big from an account that is full or gone', async () => {
    const fails = (status: number, code: string) => trouble(signedIn({ 'POST /songs': { status, body: { code } } }).client.write('u1', 'songs', 'x', null, { title: '', data: {} }))
    expect(await fails(400, '23514')).toBe('too-big')
    expect(await fails(413, 'PT413')).toBe('full')
    expect(await fails(409, '23503')).toBe('signed-out')
  })
})

describe('deleting everything', () => {
  const row = { 'POST /verify-password': (c: Call): Answer => (c.body!.password === 'right' ? { body: { status: true } } : { status: 400, body: { code: 'INVALID_PASSWORD' } }), 'POST /revoke-other-sessions': { body: { status: true } }, 'DELETE /': { status: 204 }, 'POST /sign-out': { body: { success: true } } }
  const steps = (d: ReturnType<typeof desktop>) => d.calls.map((c) => `${c.method} ${c.path}`).filter((c) => c !== 'GET /token')

  it('checks the password before touching anything', async () => {
    const d = desktop(row)
    d.setCookie(`${SESSION}=x`)
    await expect(d.client.remove('wrong')).rejects.toThrow("That password isn't right.")
    expect(steps(d)).toEqual(['POST /verify-password'])
    expect(d.cookie()).not.toBeNull()
  })

  it('signs the other computers out first, and ends here even where the sign-in itself has to stay', async () => {
    const d = desktop(row)
    d.setCookie(`${SESSION}=x`)
    await d.client.remove('right')
    expect(steps(d)).toEqual(['POST /verify-password', 'POST /revoke-other-sessions', 'DELETE /songs', 'DELETE /notes', 'POST /delete-user', 'POST /sign-out'])
    expect(d.cookie()).toBeNull()
  })

  it('stays signed in when the songs could not be deleted, so it can be tried again', async () => {
    const d = desktop({ ...row, 'DELETE /': 'down' })
    d.setCookie(`${SESSION}=x`)
    expect(await trouble(d.client.remove('right'))).toBe('offline')
    expect(d.cookie()).not.toBeNull()
  })
})

describe('two accounts on one computer', () => {
  it("never puts one person's songs in another's account", async () => {
    const d = desktop({ 'GET /songs': { body: [] }, 'POST /songs': { body: [{ revision: 1 }] } })
    d.setCookie(`${SESSION}=x`)
    expect(await trouble(d.client.write('somebody-else', 'songs', 'x', null, { title: '', data: {} }))).toBe('switched')
    // Asked once more, in case the pass was an old one, and never got near the songs.
    expect(d.calls.map((c) => c.path)).toEqual(['/token', '/token'])
  })
})

describe('on the web', () => {
  it('leaves the session to the browser, and notices when the browser refuses it', async () => {
    const s = server({ 'POST /sign-in/email': signsIn, 'GET /token': { status: 401, body: { code: 'UNAUTHORIZED' } } })
    const client = accountClient({ config, fetch: s.fetch })
    expect(await trouble(client.signIn(user.email, 'password-1'))).toBe('cookies')
    expect(s.calls[0].headers.origin).toBeUndefined()
    expect(s.calls[1].headers.cookie).toBeUndefined()
  })
})

describe('what the page may ask of the main process', () => {
  const calls: unknown[][] = []
  const client = new Proxy({}, { get: (_t, what) => async (...args: unknown[]) => { calls.push([what, ...args]); return what === 'read' ? null : undefined } }) as AccountApi

  it('refuses anything that is not a proper request', async () => {
    const bad: [unknown, unknown][] = [
      ['constructor', []], ['token', []], ['signIn', ['a']], ['signIn', [{}, 'x']], ['heads', ['u', 'user']], ['heads', ['songs']], ['read', ['u', 'songs', '']], ['read', ['u', 'songs', 'x'.repeat(81)]],
      ['write', ['u', 'songs', 'x', 0, null]], ['write', ['u', 'songs', 'x', '1&id=eq.y', null]], ['write', ['u', 'songs', 'x', 1, { title: 1, data: {} }]], ['confirm', ['a@b.c', '12 34', 'x']], ['me', 'nope'], [null, []]
    ]
    for (const [what, args] of bad) expect((await answerAccount(client, what, args)).ok, JSON.stringify([what, args])).toBe(false)
    expect(calls).toEqual([])
  })

  it('passes answers and trouble through whole', async () => {
    const through = accountThrough((what, args) => answerAccount(client, what, args))
    expect(await through.read('u1', 'songs', 'x')).toBeNull()
    const failing = accountThrough(async () => ({ ok: false, trouble: 'full', error: 'Your account is full.' }))
    const err = await failing.heads('u1', 'songs').catch((e: AccountError) => e)
    expect(err).toBeInstanceOf(AccountError)
    expect((err as AccountError).kind).toBe('full')
  })
})

describe('the config', () => {
  it('can be left empty, and holds nothing but addresses', () => {
    const off = { authUrl: '', dataUrl: '', origin: '' }
    expect(accountsOn(off)).toBe(false)
    expect(accountHosts(off)).toBe('')
    expect(accountHosts(config)).toBe('https://auth.test https://data.test')
    for (const url of [ACCOUNT.authUrl, ACCOUNT.dataUrl].filter(Boolean)) expect(new URL(url)).toMatchObject({ protocol: 'https:', username: '', password: '', search: '' })
  })
})
