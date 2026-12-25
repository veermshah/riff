// Where the recordings behind Riff's studio instruments come from, and how to
// get them. Every source allows commercial use and passing on; the licences
// are listed in src/renderer/public/samples/CREDITS.md. Each is pinned to one
// commit or one file, so building the samples again gives the same sounds.

import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'

/** Downloads are kept here between runs. Only audio is read from it; nothing in it is ever run. */
export const CACHE = resolve(process.env.RIFF_SOUNDS ?? 'node_modules/.cache/riff-samples')

const REPOS = {
  salamander: 'sfzinstruments/SalamanderGrandPiano/3382bf9496bba2486f5ab0de55a264d1dfc38404',
  rhodes: 'sfzinstruments/jlearman.jRhodes3d/4508215a0ec6613a2af19d6f4dc7b329e0e7bba0',
  rusty: 'sfzinstruments/karoryfer.big-rusty-drums/f07ce00df34a46b6b08375be56fe116cf15782bc',
  gretsch: 'sfzinstruments/karoryfer.black-and-green-guitars/b3b3249d37dc977a1a297bd2dc053e6d9b6b805c',
  emily: 'sfzinstruments/karoryfer.emilyguitar/b4920dc662fd9cad6dcaccdeecffdd91c8725d8c',
  growly: 'sfzinstruments/karoryfer.growlybass/4f483268fc66b5a6d5781d421c0d11b8d08d3fc6',
  virtuosity: 'sfzinstruments/virtuosity_drums/9f04cf9a734527edfbb0a4eee1f674e45bbf71bc',
  vcsl: 'sgossner/VCSL/c1ea7bcc3c7309650ab0da9d15c9cd1fbc4a4c7e',
  vsco: 'sgossner/VSCO-2-CE/440300901dfe9275fd84e0b7763af1f8443ae62e',
  martin: 'sfzinstruments/Discord-SFZ-GM-Bank/7a9c478fe331f94f246d33332f0adedb25bbbe27'
}

/** An archive of 2.8 GB: only the files that are used are read out of it. */
const ZIPS = { drskit: 'https://drumgizmo.org/kits/DRSKit/DRSKit2_1.zip' }

async function get(url, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(100_000) })
      if (res.ok) return Buffer.from(await res.arrayBuffer())
      throw new Error(`${res.status} ${url}`)
    } catch (err) {
      if (attempt >= 4) throw err
      await new Promise((r) => setTimeout(r, 1500 * attempt))
    }
  }
}

const listings = new Map()

/** What a zip on the web holds, by name, read from the index at its end. */
function listing(url) {
  if (!listings.has(url)) {
    listings.set(url, (async () => {
      const size = Number((await fetch(url, { method: 'HEAD' })).headers.get('content-length'))
      const tail = await get(url, { Range: `bytes=${size - 70_000}-${size - 1}` })
      const end = tail.lastIndexOf('PK\x05\x06', undefined, 'latin1')
      const [length, start] = [tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16)]
      const dir = await get(url, { Range: `bytes=${start}-${start + length - 1}` })
      const files = new Map()
      for (let p = 0; p + 46 <= dir.length && dir.readUInt32LE(p) === 0x02014b50; ) {
        const [name, extra, comment] = [28, 30, 32].map((o) => dir.readUInt16LE(p + o))
        files.set(dir.toString('utf8', p + 46, p + 46 + name), { method: dir.readUInt16LE(p + 10), packed: dir.readUInt32LE(p + 20), at: dir.readUInt32LE(p + 42) })
        p += 46 + name + extra + comment
      }
      return files
    })())
  }
  return listings.get(url)
}

/** A source file on disk, downloaded if it isn't there yet. `from` is "source:path/in/it". */
export async function source(from) {
  const cut = from.indexOf(':')
  const [id, path] = [from.slice(0, cut), from.slice(cut + 1)]
  const file = join(CACHE, id, path.replace(/[^\w./ '#-]/g, '_').replace(/\.\.+/g, '_'))
  if (existsSync(file)) return file
  let bytes
  if (REPOS[id]) bytes = await get(`https://raw.githubusercontent.com/${REPOS[id]}/${path.split('/').map(encodeURIComponent).join('/')}`)
  else {
    const url = ZIPS[id]
    const entry = (await listing(url)).get(path)
    if (!entry) throw new Error(`${path} is not in ${id}`)
    const head = await get(url, { Range: `bytes=${entry.at}-${entry.at + 29}` })
    const at = entry.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
    bytes = await get(url, { Range: `bytes=${at}-${at + entry.packed - 1}` })
    if (entry.method === 8) bytes = inflateRawSync(bytes)
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.part`, bytes)
  renameSync(`${file}.part`, file)
  return file
}

/** Run jobs a few at a time. */
export async function pool(jobs, width = 8) {
  const out = []
  let next = 0
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < jobs.length) {
      const i = next++
      out[i] = await jobs[i]()
    }
  }))
  return out
}
