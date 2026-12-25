import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newestRelease } from '../src/shared/downloads'
import { fileFor, updateFrom } from '../src/shared/update'

const world = vi.hoisted(() => ({ dir: '', relaunched: [] as unknown[] }))
vi.mock('electron', () => ({
  app: { getPath: () => join(world.dir, 'data'), runningUnderARM64Translation: false, relaunch: (o: unknown) => void world.relaunched.push(o) },
  net: { fetch: (...a: Parameters<typeof fetch>) => fetch(...a) }
}))

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

describe('which file updates a copy of Riff', () => {
  it('fits the system and the chip', () => {
    expect(fileFor({ platform: 'darwin', arch: 'arm64' })).toBe('Riff-mac-arm64.zip')
    expect(fileFor({ platform: 'darwin', arch: 'x64', translated: true })).toBe('Riff-mac-arm64.zip')
    expect(fileFor({ platform: 'win32', arch: 'x64' })).toBe('Riff-windows-x64.exe')
    expect(fileFor({ platform: 'linux', arch: 'x64', appImage: '/x' })).toBe('Riff-linux-x64.AppImage')
    // A Debian package belongs to the system's own installer.
    expect(fileFor({ platform: 'linux', arch: 'x64' })).toBeNull()
    expect(fileFor({ platform: 'freebsd', arch: 'x64' })).toBeNull()
  })
  it('is only one that GitHub vouches for', () => {
    const release = (digest?: string) => newestRelease([{ tag_name: 'v2.0.0', assets: [{ name: 'Riff-windows-x64.exe', size: 9, digest }] }])!
    const pc = { platform: 'win32', arch: 'x64' }
    expect(updateFrom(release(`sha256:${'a'.repeat(64)}`), pc)).toEqual({
      version: '2.0.0', file: 'Riff-windows-x64.exe', size: 9, digest: 'a'.repeat(64), url: 'https://github.com/veermshah/riff/releases/download/v2.0.0/Riff-windows-x64.exe'
    })
    for (const bad of [undefined, 'sha256:xyz', `md5:${'a'.repeat(32)}`]) expect(updateFrom(release(bad), pc)).toBeNull()
    expect(updateFrom(release(`sha256:${'a'.repeat(64)}`), { platform: 'darwin', arch: 'arm64' })).toBeNull()
  })
})

describe.runIf(process.platform === 'linux')('putting a new version in', () => {
  const next = Buffer.from('the new Riff'.repeat(5000))
  let server: Server
  let image = ''
  let update: Parameters<(typeof import('../src/main/update'))['prepare']>[0]
  beforeEach(async () => {
    world.dir = mkdtempSync(join(tmpdir(), 'riff-test-'))
    world.relaunched = []
    image = join(world.dir, 'Riff.AppImage')
    writeFileSync(image, 'the old Riff', { mode: 0o755 })
    vi.stubEnv('APPIMAGE', image)
    server = createServer((_q, res) => res.end(next))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    update = { version: '2.0.0', file: 'Riff-linux-x64.AppImage', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, size: next.length, digest: sha(next) }
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    server.close()
    rmSync(world.dir, { recursive: true, force: true })
  })
  const load = () => import('../src/main/update')

  it('waits until it is told to, then swaps in one move', async () => {
    const { prepare, clearUpdates } = await load()
    const install = (await prepare(update))!
    expect(readFileSync(image, 'utf8')).toBe('the old Riff')
    install(false)
    expect(readFileSync(image).equals(next)).toBe(true)
    expect(statSync(image).mode & 0o111).toBeTruthy()
    expect(world.relaunched).toEqual([])
    clearUpdates()
    expect(readdirSync(world.dir).filter((f) => f !== 'data')).toEqual(['Riff.AppImage'])
    expect(existsSync(join(world.dir, 'data/update'))).toBe(false)
  })
  it('opens the new one when asked to restart', async () => {
    const install = (await (await load()).prepare(update))!
    const was = process.argv
    process.argv = ['riff', '--no-sandbox', '/songs/mine.riff']
    try { install(true) } finally { process.argv = was }
    expect(world.relaunched).toEqual([{ execPath: image, args: ['--no-sandbox'] }])
  })
  it('refuses a file that is not the one that was released', async () => {
    const { prepare } = await load()
    await expect(prepare({ ...update, digest: '0'.repeat(64) })).rejects.toThrow('not the file')
    await expect(prepare({ ...update, size: 10 })).rejects.toThrow('bigger')
    await expect(prepare({ ...update, size: next.length + 1 })).rejects.toThrow('not the file')
    expect(readFileSync(image, 'utf8')).toBe('the old Riff')
    expect(readdirSync(join(world.dir, 'data/update')).filter((f) => !f.endsWith('.part'))).toEqual([])
  })
  it('does not fetch the same file twice', async () => {
    const { prepare } = await load()
    await prepare(update)
    server.close()
    server.closeAllConnections()
    expect(await prepare(update)).toBeTypeOf('function')
  })
})
