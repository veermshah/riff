import type { ModelFile } from '@shared/vocals/kokoro'
import { store } from './db'

// Downloads for the guide voices, kept on this computer. They arrive in pieces
// that are stored as they come, so a dropped connection carries on where it
// stopped, and nothing is used before the whole file has been checked.

const DB = { name: 'riff-voices', version: 1, stores: ['pieces', 'files'] }
const pieces = store<Uint8Array>(DB, 'pieces')
const files = store<{ size: number }>(DB, 'files')
const PIECE = 4 * 1024 * 1024

const keyOf = (f: ModelFile, n: number) => `${f.sha256}:${String(n).padStart(4, '0')}`
const count = (f: ModelFile) => Math.ceil(f.size / PIECE)

export type Trouble = 'full' | 'cut' | 'wrong' | 'gone'
const SAY: Record<Trouble, string> = {
  full: 'There is not enough room on this computer for the voices. Free up some space and try again.',
  cut: 'The connection dropped. Try again and it carries on where it stopped.',
  wrong: 'What arrived was damaged, so it was thrown away. Try again.',
  gone: 'The voices could not be reached. Check your internet connection and try again.'
}
export class DownloadError extends Error {
  constructor(public why: Trouble) {
    super(SAY[why])
  }
}

export const has = async (f: ModelFile) => !!(await files.get(f.sha256))

/** How many bytes of a file are here already. */
export async function arrived(f: ModelFile): Promise<number> {
  if (await has(f)) return f.size
  const keys = new Set(await pieces.keys())
  let n = 0
  while (n < count(f) && keys.has(keyOf(f, n))) n++
  return Math.min(f.size, n * PIECE)
}

export async function read(f: ModelFile): Promise<Uint8Array<ArrayBuffer> | null> {
  const out = new Uint8Array(f.size)
  for (let n = 0; n < count(f); n++) {
    const p = await pieces.get(keyOf(f, n))
    if (!p) return null
    out.set(p, n * PIECE)
  }
  return out
}

export async function remove(f: ModelFile) {
  await files.delete(f.sha256)
  for (const k of await pieces.keys()) if (k.startsWith(f.sha256)) await pieces.delete(k)
}

async function hash(b: Uint8Array<ArrayBuffer>) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('')
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const id = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { clearTimeout(id); resolve() }, { once: true })
})

/** Fetch a file, or the rest of it. `onProgress` gets the bytes that are here. */
export async function fetchFile(f: ModelFile, onProgress: (bytes: number) => void, signal: AbortSignal) {
  let tries = 0
  for (let have = await arrived(f); have < f.size;) {
    onProgress(have)
    try {
      await carryOn(f, have, onProgress, signal)
    } catch (err) {
      signal.throwIfAborted()
      if (err instanceof DownloadError) throw err
    }
    const now = await arrived(f)
    // Keep trying for as long as something comes through.
    tries = now > have ? 0 : tries + 1
    if (now < f.size && tries > 3) throw new DownloadError(now ? 'cut' : 'gone')
    have = now
    if (have < f.size) await wait(1000 * 2 ** tries, signal)
    signal.throwIfAborted()
  }
  if (await has(f)) return
  const whole = await read(f)
  if (!whole || (await hash(whole)) !== f.sha256) {
    await remove(f)
    throw new DownloadError('wrong')
  }
  if (!(await files.put(f.sha256, { size: f.size }))) throw new DownloadError('full')
}

async function carryOn(f: ModelFile, have: number, onProgress: (bytes: number) => void, signal: AbortSignal) {
  const res = await fetch(f.url, { signal, headers: have ? { Range: `bytes=${have}-` } : {}, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
  // A server that starts over is fine; the pieces are just written again.
  let at = res.status === 206 ? have : 0
  const piece = new Uint8Array(PIECE)
  let filled = 0
  const keep = async () => {
    if (!(await pieces.put(keyOf(f, Math.floor((at - 1) / PIECE)), piece.slice(0, filled)))) throw new DownloadError('full')
    filled = 0
  }
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    for (let i = 0; i < value.length;) {
      const n = Math.min(value.length - i, PIECE - filled, f.size - at)
      if (n <= 0) return
      piece.set(value.subarray(i, i + n), filled)
      filled += n
      at += n
      i += n
      if (filled === PIECE || at === f.size) await keep()
    }
    onProgress(at)
  }
}
