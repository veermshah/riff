import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onlyMine } from './helpers/onlyMine'
import { MockOpenAi } from './mocks/openai'

// The browser is whatever `browser` does with the address it is given.
const world = vi.hoisted(() => ({ dir: '', browser: async (_url: string): Promise<unknown> => undefined }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => world.dir },
  net: { fetch: (...a: Parameters<typeof fetch>) => fetch(...a) },
  shell: { openExternal: async (url: string) => void world.browser(url) },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {} }
}))

type Session = typeof import('../src/main/chatgpt/session')
let mock: MockOpenAi
let session: Session
let pages: { status: number; html: string }[] = []

/** Follow the sign-in page back to Riff, as a browser would. */
const follow = async (url: string) => {
  // A page from the test before may still be on its way.
  const mine = pages
  const res = await fetch(url)
  mine.push({ status: res.status, html: await res.text() })
}
/** Start afresh, as when the app is opened again: same files, new memory. */
const reopen = async () => {
  vi.resetModules()
  session = await import('../src/main/chatgpt/session')
}

beforeEach(async () => {
  mock = await new MockOpenAi().start()
  world.dir = mkdtempSync(join(tmpdir(), 'riff-test-'))
  world.browser = follow
  pages = []
  vi.stubEnv('RIFF_DEV_OPENAI', mock.url)
  vi.stubEnv('ANTHROPIC_API_KEY', '')
  await reopen()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  session.cancelSignIn()
  await mock.stop()
  rmSync(world.dir, { recursive: true, force: true })
})

const stored = () => JSON.parse(JSON.parse(readFileSync(join(world.dir, 'secrets/chatgpt.json'), 'utf8')).data) as { hostId: string; active: { access: string; refresh: string; expires: number } | null; accounts: { clientId: string }[] }
const failure = (p: Promise<unknown>) => p.then(() => 'it worked', (e: Error) => e.message)

describe('signing in with ChatGPT', () => {
  it('connects an account, keeps it private, and remembers it', async () => {
    expect(session.accounts()).toEqual({ account: null, saved: [] })
    expect(await session.connect()).toEqual({ first: true })
    expect(session.accounts().account).toMatchObject({ email: 'singer@example.com', id: expect.stringMatching(/^oaiapp_/) })
    await vi.waitFor(() => expect(pages[0]?.status).toBe(200))
    expect(pages[0].html).toContain("You&#39;re signed in")
    expect(await session.token()).toEqual({ ok: true, token: stored().active!.access })
    for (const f of readdirSync(join(world.dir, 'secrets'))) expect(onlyMine(join(world.dir, 'secrets', f)), f).toBe(true)
    await reopen()
    expect((await session.token()).ok).toBe(true)
  })

  it('uses the same registration and computer id next time', async () => {
    await session.connect()
    const { id } = session.accounts().account!
    expect(await session.disconnect()).toEqual({ confirmed: true })
    expect(mock.revoked).toHaveLength(1)
    expect(session.accounts()).toEqual({ account: null, saved: [{ id, email: 'singer@example.com' }] })
    expect(await session.token()).toMatchObject({ ok: false })
    expect(await session.connect(id)).toEqual({ first: false })
    const [a, b] = mock.authorized
    expect(b.get('client_id')).toBe(id)
    expect(b.get('login_hint')).toBe('singer@example.com')
    expect(b.get('ext_agent_host_id')).toBe(a.get('ext_agent_host_id'))
    for (const k of ['state', 'nonce', 'code_challenge']) expect(b.get(k)).not.toBe(a.get(k))
  })

  it('stops when the musician says no, and explains', async () => {
    mock.signIn = 'deny'
    expect(await failure(session.connect())).toMatch(/didn't allow it/)
    await vi.waitFor(() => expect(pages).toHaveLength(1))
    expect(pages[0]).toMatchObject({ status: 400, html: expect.stringContaining('Not signed in') })
    expect(session.accounts().account).toBeNull()
  })

  it('notices when the plan was not shared, and asks for it plainly the next time', async () => {
    mock.signIn = 'no-plan'
    expect(await failure(session.connect())).toMatch(/didn't let Riff use your ChatGPT plan/)
    const { account, saved } = session.accounts()
    expect(account).toBeNull()
    mock.signIn = 'allow'
    await session.connect(saved[0].id)
    expect(mock.authorized[1].get('prompt')).toBe('consent')
    expect(session.accounts().account?.id).toBe(saved[0].id)
  })

  it('ignores answers that are not for this sign-in', async () => {
    // An answer to some other sign-in is no answer: Riff goes on waiting.
    mock.signIn = 'wrong-state'
    const waiting = failure(session.connect())
    await vi.waitFor(() => expect(mock.authorized).toHaveLength(1))
    expect(await Promise.race([waiting, new Promise((r) => setTimeout(r, 150, 'still waiting'))])).toBe('still waiting')
    session.cancelSignIn()
    expect(await waiting).toBe('')
    mock.signIn = 'wrong-issuer'
    expect(await failure(session.connect())).toMatch(/somewhere other than ChatGPT/)
    mock.signIn = 'allow'
    const bent: [Record<string, unknown>, RegExp][] = [
      [{ nonce: 'other' }, /different request/], [{ aud: 'other' }, /another app/], [{ iss: 'https://evil.example' }, /wrong issuer/],
      [{ exp: 1000 }, /clock/], [{ aud: ['x', 'y'] }, /another app/]
    ]
    for (const [claims, why] of bent) {
      mock.idToken = claims
      expect(await failure(session.connect())).toMatch(why)
    }
    mock.idToken = {}
    mock.badSignature = true
    expect(await failure(session.connect())).toMatch(/wrong signature/)
    expect(session.accounts()).toEqual({ account: null, saved: [] })
  })

  it('refuses a different account under an old registration', async () => {
    await session.connect()
    const { id } = session.accounts().account!
    mock.subject = 'user-2'
    expect(await failure(session.connect(id))).toMatch(/different ChatGPT account/)
    expect(session.accounts().account?.id).toBe(id)
    // A new registration is fine, and the old session is closed.
    mock.email = 'other@example.com'
    await session.connect()
    expect(session.accounts()).toMatchObject({ account: { email: 'other@example.com' }, saved: [{ id }] })
    await vi.waitFor(() => expect(mock.revoked).toHaveLength(1))
  })

  it('only answers the browser it sent out, once', async () => {
    const seen: string[] = []
    world.browser = async (url) => {
      const back = new URL(new URL(url).searchParams.get('redirect_uri')!)
      expect(back.hostname).toBe('127.0.0.1')
      const get = (path: string, headers = {}, method = 'GET') => new Promise<number>((r) => request({ host: '127.0.0.1', port: back.port, path, headers, method }, (res) => { res.resume(); r(res.statusCode!) }).end())
      seen.push(`${await get('/')} ${await get('/auth/callback?state=x', { Host: 'evil.example' })} ${await get('/auth/callback?state=x', {}, 'POST')} ${await get('//evil/auth')} ${await get('/auth/callback?state=x&code=stolen&client_id=evil')}`)
      await follow(url)
    }
    await session.connect()
    expect(seen).toEqual(['404 404 404 404 400'])
    expect(session.accounts().account).not.toBeNull()
  })

  it('can be cancelled, and a new attempt replaces the old one', async () => {
    let port = ''
    world.browser = async (url) => { port = new URL(new URL(url).searchParams.get('redirect_uri')!).port }
    const first = failure(session.connect())
    await vi.waitFor(() => expect(port).not.toBe(''))
    const second = failure(session.connect())
    expect(await first).toBe('')
    session.cancelSignIn()
    expect(await second).toBe('')
    await expect(fetch(`http://127.0.0.1:${port}/auth/callback`)).rejects.toThrow()
  })
})

describe('keeping the sign-in alive', () => {
  it('renews once for everyone who asks at the same time', async () => {
    await session.connect()
    const old = stored().active!
    mock.refreshDelay = 50
    const got = await Promise.all([session.token(old.access), session.token(old.access), session.token()])
    expect(mock.refreshes).toBe(1)
    expect(new Set(got.map((g) => g.ok && g.token)).size).toBe(1)
    expect(stored().active!.refresh).not.toBe(old.refresh)
    // Someone who was turned down with the old one gets the new one without another renewal.
    expect(await session.token(old.access)).toEqual(got[0])
    expect(mock.refreshes).toBe(1)
  })

  it('renews before a token runs out', async () => {
    mock.expiresIn = 60
    await session.connect()
    mock.expiresIn = 3600
    await session.token()
    await session.token()
    expect(mock.refreshes).toBe(1)
  })

  it('signs out when OpenAI has ended the session, and tells the page', async () => {
    await session.connect()
    const changed = vi.fn()
    session.onChange(changed)
    const { access } = stored().active!
    mock.disconnect()
    expect(await session.token(access)).toEqual({ ok: false, error: expect.stringMatching(/Sign in again/) })
    expect(changed).toHaveBeenCalledOnce()
    expect(session.accounts()).toMatchObject({ account: null, saved: [{ email: 'singer@example.com' }] })
  })

  it('keeps the sign-in through a passing problem', async () => {
    mock.expiresIn = 60
    await session.connect()
    const { access } = stored().active!
    mock.refreshError = { status: 503, error: 'temporarily_unavailable' }
    // The old token still has a minute left.
    expect(await session.token()).toEqual({ ok: true, token: access })
    expect(session.accounts().account).not.toBeNull()
    mock.refreshError = null
    expect((await session.token() as { token: string }).token).not.toBe(access)
  })

  it('does not bring back an account that signed out during a renewal', async () => {
    await session.connect()
    mock.refreshDelay = 60
    const renewing = session.token(stored().active!.access)
    await vi.waitFor(() => expect(mock.refreshes).toBe(1))
    void session.disconnect()
    expect(await renewing).toMatchObject({ ok: false })
    expect(stored().active).toBeNull()
  })

  it('does not start spending on a key when the sign-in ends by itself', async () => {
    const { aiAuth, publicSettings, updateSettings } = await import('../src/main/settings')
    updateSettings({ apiKey: 'sk-ant-x' })
    expect(aiAuth()).toMatchObject({ provider: 'anthropic', apiKey: 'sk-ant-x' })
    await session.connect()
    updateSettings({ ai: 'chatgpt', model: 'gpt-6-luna' })
    expect(aiAuth()).toMatchObject({ provider: 'chatgpt', model: 'gpt-6-luna' })
    mock.disconnect()
    await session.token(stored().active!.access)
    expect(publicSettings()).toMatchObject({ ai: null, hasKey: true })
    expect(aiAuth()).toBeNull()
    expect(updateSettings({ ai: 'anthropic' })).toMatchObject({ ai: 'anthropic', models: { chatgpt: 'gpt-6-luna' } })
    expect(updateSettings({ apiKey: '' }).ai).toBeNull()
  })

  it('forgets a registration OpenAI no longer knows', async () => {
    await session.connect()
    mock.refreshError = { status: 401, error: 'invalid_client' }
    expect(await session.token(stored().active!.access)).toMatchObject({ ok: false })
    expect(session.accounts()).toEqual({ account: null, saved: [] })
  })

  it('says so when signing out could not be confirmed', async () => {
    await session.connect()
    await mock.stop()
    expect(await session.disconnect()).toEqual({ confirmed: false })
    expect(session.accounts().account).toBeNull()
  })
})
