import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { explainYouTube, fitTags, readClient, videoResource } from '../src/shared/youtube'
import { CLIENT, MockGoogle } from './mocks/google'

type Answer = { ok: boolean; problem?: string; error?: string; id?: string; channel?: { name: string; subscribers: number }; videos?: { views: number; privacy: string }[] }
const world = vi.hoisted(() => ({
  dir: '',
  browser: async (_url: string): Promise<unknown> => undefined,
  calls: new Map<string, (e: null, ...a: unknown[]) => Promise<unknown>>(),
  events: [] as { done: number; waiting: boolean }[]
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => world.dir },
  net: { fetch: (...a: Parameters<typeof fetch>) => fetch(...a) },
  shell: { openExternal: async (url: string) => void world.browser(url) },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: { getAllWindows: () => [{ focus() {}, webContents: { send: (_c: string, p: { done: number; waiting: boolean }) => world.events.push(p) } }] },
  ipcMain: { handle: (name: string, fn: (e: null, ...a: unknown[]) => Promise<unknown>) => world.calls.set(name, fn) }
}))

let mock: MockGoogle
const call = async (name: string, ...args: unknown[]) => (await world.calls.get(`desktop:youtube:${name}`)!(null, ...args)) as Answer

beforeEach(async () => {
  mock = await new MockGoogle().start()
  world.dir = mkdtempSync(join(tmpdir(), 'riff-test-'))
  world.browser = async (url) => (await fetch(url)).text()
  world.events = []
  vi.stubEnv('RIFF_DEV_GOOGLE', mock.url)
  vi.resetModules()
  await import('../src/main/youtube')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await call('cancelConnect')
  await mock.stop()
  rmSync(world.dir, { recursive: true, force: true })
})

const connect = async () => { await call('client', CLIENT); return call('connect') }
const details = { title: 'Late <Night>', description: 'Words', tags: ['pop', 'ann lee'], madeWithAi: true, forKids: false }
function video(size: number) {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) bytes[i] = (i * 31) & 255
  bytes.set([0x1a, 0x45, 0xdf, 0xa3])
  return bytes
}

describe('connecting a channel', () => {
  it('signs in through the browser and keeps the keys to itself', async () => {
    expect(await call('status')).toEqual({ client: false, connected: false, paused: null })
    expect(await call('connect')).toMatchObject({ ok: false, problem: 'setup' })
    const done = await connect()
    expect(done).toMatchObject({ ok: true, channel: { name: 'Ann Lee', subscribers: 1234, views: 56789 } })
    expect(JSON.stringify([done, await call('status')])).not.toMatch(/ya29|1\/\/refresh|GOCSPX/)
    expect(readFileSync(join(world.dir, 'secrets/youtube.json'), 'utf8')).toContain('1//refresh')
    expect(await call('disconnect')).toEqual({ confirmed: true })
    expect(mock.revoked).toEqual(['1//refresh'])
    expect(await call('status')).toMatchObject({ client: true, connected: false })
  })

  it('ignores a wrong answer and still accepts the right one', async () => {
    let wrong = 0
    world.browser = async (url) => {
      const back = new URL(url).searchParams.get('redirect_uri')!
      wrong = (await fetch(`${back}?code=stolen&state=guess`)).status
      await fetch(url)
    }
    expect(await connect()).toMatchObject({ ok: true })
    expect(wrong).toBe(400)
  })

  it('explains no, a missing permission, a missing channel and a wrong secret', async () => {
    mock.consent = 'deny'
    expect(await connect()).toMatchObject({ ok: false, problem: 'cancelled' })
    mock.consent = 'one-box'
    expect(await call('connect')).toMatchObject({ ok: false, problem: 'refused', error: expect.stringContaining('both boxes') })
    expect(mock.revoked).toHaveLength(1)
    mock.consent = 'allow'
    mock.noChannel = true
    expect(await call('connect')).toMatchObject({ ok: false, problem: 'no-channel' })
    await call('client', { ...CLIENT, secret: 'GOCSPX-something-else' })
    expect(await call('connect')).toMatchObject({ ok: false, problem: 'setup' })
  })

  it('renews an old token quietly and says when Google ended it', async () => {
    await connect()
    mock.expireTokens()
    expect(await call('stats', [])).toMatchObject({ ok: true })
    mock.expireTokens()
    mock.ended = true
    expect(await call('stats', [])).toMatchObject({ ok: false, problem: 'expired', error: expect.stringContaining('Connect again') })
    expect(await call('status')).toMatchObject({ connected: false })
  })

  it('knows the one-week limit of a project in testing', async () => {
    await connect()
    mock.ended = true
    vi.useFakeTimers({ now: Date.now() + 7.1 * 86_400_000, toFake: ['Date'] })
    expect(await call('stats', [])).toMatchObject({ problem: 'expired', error: expect.stringContaining('Testing') })
    vi.useRealTimers()
  })
})

describe('uploading', () => {
  it('sends every byte, always private, with the AI answer', async () => {
    await connect()
    const bytes = video(2_700_001)
    const done = await call('upload', { bytes, type: 'video/webm', details: { ...details, privacyStatus: 'public', status: { privacyStatus: 'public' } } })
    expect(done).toMatchObject({ ok: true, id: mock.videos[0].id })
    expect(Buffer.compare(mock.videos[0].bytes, Buffer.from(bytes))).toBe(0)
    expect(mock.videos[0].resource).toMatchObject({ snippet: { title: 'Late ‹Night›', categoryId: '10' }, status: { privacyStatus: 'private', containsSyntheticMedia: true, selfDeclaredMadeForKids: false } })
    expect(world.events.map((e) => e.done)).toEqual([...world.events.map((e) => e.done)].sort((a, b) => a - b))
    expect(await call('stats', [done.id])).toMatchObject({ videos: [{ views: 42, privacy: 'private' }] })
  })

  it('goes on after a cut line, a server error and a lost answer, without a double', async () => {
    await connect()
    Object.assign(mock, { drops: 1, hiccups: 1, losesAnswers: 1 })
    const bytes = video(1_500_000)
    expect(await call('upload', { bytes, type: 'video/webm', details })).toMatchObject({ ok: true })
    expect(mock.videos).toHaveLength(1)
    expect(Buffer.compare(mock.videos[0].bytes, Buffer.from(bytes))).toBe(0)
    expect(world.events.some((e) => e.waiting)).toBe(true)
  }, 20_000)

  it('waits when the line stays dead, and later goes on where it stopped', async () => {
    await connect()
    const { send } = await import('../src/main/youtube/upload')
    const bytes = video(2_500_000)
    const u = { bytes, type: 'video/webm', resource: videoResource(details), address: '', sent: 0 }
    const opts = { signal: new AbortController().signal, pause: 1, onProgress: (p: { done: number }) => { if (p.done > 0.4 && u.sent < 1_100_000) mock.hiccups = 99 } }
    await expect(send(u, opts)).rejects.toMatchObject({ problem: 'paused' })
    expect(u.sent).toBe(1024 * 1024)
    mock.hiccups = 0
    mock.seen = []
    expect(await send(u, { ...opts, onProgress: () => {} })).toBe(mock.videos[0].id)
    expect(mock.seen.map((x) => x.body)).toEqual(['bytes */2500000', 'bytes 1048576-2097151/2500000', 'bytes 2097152-2499999/2500000'])
    expect(Buffer.compare(mock.videos[0].bytes, Buffer.from(bytes))).toBe(0)
  })

  it('asks what arrived when a piece came twice, but takes a real no for an answer', async () => {
    await connect()
    mock.mixups = 2
    const bytes = video(2_500_000)
    expect(await call('upload', { bytes, type: 'video/webm', details })).toMatchObject({ ok: true })
    expect(Buffer.compare(mock.videos[0].bytes, Buffer.from(bytes))).toBe(0)
    mock.never = true
    expect(await call('upload', { bytes, type: 'video/webm', details })).toMatchObject({ ok: false, problem: 'failed' })
    expect(mock.videos).toHaveLength(1)
  })

  it('starts over when YouTube forgot the upload', async () => {
    await connect()
    mock.forgets = true
    expect(await call('upload', { bytes: video(5000), type: 'video/webm', details })).toMatchObject({ ok: true })
    expect(mock.videos).toHaveLength(1)
  })

  it('keeps the video when today’s limit is reached, and sends it later', async () => {
    await connect()
    mock.refuse = { status: 403, reason: 'quotaExceeded' }
    expect(await call('upload', { bytes: video(5000), type: 'video/webm', details })).toMatchObject({ ok: false, problem: 'quota' })
    expect(await call('status')).toMatchObject({ paused: { title: 'Late ‹Night›', done: 0 } })
    mock.refuse = null
    expect(await call('resume')).toMatchObject({ ok: true })
    expect(await call('status')).toMatchObject({ paused: null })
  })

  it('can be stopped, and refuses what isn’t a video', async () => {
    await connect()
    mock.slow = 300
    const going = call('upload', { bytes: video(3_000_000), type: 'video/webm', details })
    await vi.waitFor(() => expect(world.events.length).toBeGreaterThan(0), 3000)
    await call('cancelUpload')
    expect(await going).toMatchObject({ ok: false, problem: 'cancelled' })
    expect(await call('status')).toMatchObject({ paused: null })
    expect(mock.videos).toHaveLength(0)
    for (const bad of [null, {}, { bytes: 'text' }, { bytes: new Uint8Array(5000), type: 'video/webm', details }]) expect(await call('upload', bad)).toMatchObject({ ok: false, problem: 'refused' })
  })
})

describe('what is typed in', () => {
  it('reads Google’s file and nothing else', () => {
    const file = JSON.stringify({ installed: { client_id: CLIENT.id, client_secret: CLIENT.secret, redirect_uris: ['http://localhost'] } })
    expect(readClient({ file })).toEqual(CLIENT)
    expect(readClient({ id: ` ${CLIENT.id} `, secret: CLIENT.secret })).toEqual(CLIENT)
    for (const bad of [null, { file: '{' }, { file: '{"web":{}}' }, { file: 'null' }, { id: 'x', secret: CLIENT.secret }, { id: CLIENT.id, secret: 'has space here' }]) expect(readClient(bad)).toHaveProperty('wrong')
  })
  it('is cut to what YouTube accepts', () => {
    expect(videoResource({ title: 'é'.repeat(300) }).snippet.title).toHaveLength(100)
    expect(videoResource(null)).toMatchObject({ snippet: { title: 'Untitled' }, status: { privacyStatus: 'private' } })
    expect(fitTags(['a, b', 'A  B', '', 'c'])).toEqual(['a b', 'c'])
    expect(fitTags(Array.from({ length: 80 }, (_, i) => `tag number ${i}`)).map((t) => t.length + 3).reduce((a, b) => a + b, -1)).toBeLessThanOrEqual(500)
    expect(explainYouTube(403, { error: { details: [{ reason: 'SERVICE_DISABLED' }], errors: [{ reason: 'accessNotConfigured' }] } }).problem).toBe('not-enabled')
    expect(explainYouTube(400, { error: { errors: [{ reason: '<b>odd' }] } }).error).not.toContain('<')
  })
})
