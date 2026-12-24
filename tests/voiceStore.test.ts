import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ModelFile } from '@shared/vocals/kokoro'

const disk = vi.hoisted(() => ({ stores: {} as Record<string, Map<string, unknown>>, room: Infinity }))
vi.mock('../src/renderer/src/lib/db', () => ({
  store: (_db: unknown, name: string) => {
    const m = (disk.stores[name] ??= new Map())
    return {
      get: async (k: string) => m.get(k) ?? null, keys: async () => [...m.keys()], delete: async (k: string) => m.delete(k),
      put: async (k: string, v: unknown) => m.size < disk.room && !!m.set(k, v)
    }
  }
}))
import { arrived, fetchFile, has, read, remove } from '../src/renderer/src/lib/voiceStore'

const PIECE = 4 * 1024 * 1024
const data = Uint8Array.from({ length: 2 * PIECE + 1000 }, (_, i) => (i * 31) % 251)
const file: ModelFile = { name: 'm', url: 'https://example.test/m', size: data.length, sha256: createHash('sha256').update(data).digest('hex') }
const never = new AbortController().signal

/** A server that sends so many bytes per visit before the line goes dead. */
function serve(perVisit: number[], body = data, ranges = true) {
  const asked: (string | null)[] = []
  vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => {
    const range = init.headers.Range ?? null
    asked.push(range)
    const from = range && ranges ? +/\d+/.exec(range)![0] : 0
    const n = perVisit.length > 1 ? perVisit.shift()! : perVisit[0]
    if (n === 0) throw new TypeError('network')
    init.signal.throwIfAborted()
    return new Response(body.slice(from, from + n), { status: range && ranges ? 206 : 200 })
  })
  return asked
}

beforeEach(() => {
  for (const m of Object.values(disk.stores)) m.clear()
  disk.room = Infinity
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((f: () => void) => { queueMicrotask(f); return 0 }) as never)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); })

it('carries on after a dropped connection, and only counts as here once it is checked', async () => {
  const asked = serve([PIECE + 5000, Infinity])
  const seen: number[] = []
  await fetchFile(file, (n) => seen.push(n), never)
  expect(asked).toEqual([null, `bytes=${PIECE}-`])
  expect(seen.at(-1)).toBe(file.size)
  expect(await has(file)).toBe(true)
  expect(Buffer.compare(Buffer.from((await read(file))!), Buffer.from(data))).toBe(0)
  await remove(file)
  expect([await has(file), await arrived(file), await read(file)]).toEqual([false, 0, null])
})

it('starts over when the server cannot carry on', async () => {
  serve([PIECE + 10, Infinity], data, false)
  await fetchFile(file, () => {}, never)
  expect(await has(file)).toBe(true)
})

it('says what went wrong', async () => {
  serve([0])
  await expect(fetchFile(file, () => {}, never)).rejects.toMatchObject({ why: 'gone' })
  serve([PIECE + 1, 0])
  await expect(fetchFile(file, () => {}, never)).rejects.toMatchObject({ why: 'cut' })
  // What came is still there for next time.
  expect(await arrived(file)).toBe(PIECE)
  await remove(file)
  disk.room = 1
  serve([Infinity])
  await expect(fetchFile(file, () => {}, never)).rejects.toMatchObject({ why: 'full' })
})

it('throws away a file that is not what it should be', async () => {
  const bad = data.slice()
  bad[5_000_000] ^= 1
  serve([Infinity], bad)
  await expect(fetchFile(file, () => {}, never)).rejects.toMatchObject({ why: 'wrong' })
  expect(await arrived(file)).toBe(0)
})

it('stops when asked to, and keeps what it has', async () => {
  const stop = new AbortController()
  serve([PIECE + 1, Infinity])
  await expect(fetchFile(file, (n) => { if (n > PIECE) stop.abort() }, stop.signal)).rejects.toThrow()
  expect(await has(file)).toBe(false)
  expect(await arrived(file)).toBe(PIECE)
})
