import { strFromU8, strToU8, unzip, zip, type UnzipFileInfo } from 'fflate'
import { audioIds, cloneProject, normalizeProject, type Project } from '@shared/project'
import type { FileKind } from '@shared/ipc'
import { getAudio, getExtra, putAudio, putExtra, type AudioKind } from './audioStore'
import type { StoredAudio } from './audio'

// A project file is a zip: the song as JSON plus every recording, so a song
// can move to another computer whole. Plain .riff.json files from older
// versions still open.

export const PROJECT_FILE: FileKind = { label: 'Riff project', ext: ['riff', 'json'] }

/** [sample rate, channel count] then the samples of each channel, 32-bit float. */
function pack(a: StoredAudio): Uint8Array {
  const n = a.channels[0]?.length ?? 0
  const out = new Uint8Array(8 + a.channels.length * n * 4)
  new Uint32Array(out.buffer, 0, 2).set([a.sampleRate, a.channels.length])
  a.channels.forEach((c, i) => new Float32Array(out.buffer, 8 + i * n * 4, n).set(c))
  return out
}

function unpack(bytes: Uint8Array): StoredAudio | null {
  if (bytes.length < 8 || bytes.length % 4) return null
  const copy = bytes.slice()
  const [sampleRate, count] = new Uint32Array(copy.buffer, 0, 2)
  if (sampleRate < 8000 || sampleRate > 384000 || count < 1 || count > 2) return null
  const n = Math.floor((copy.length - 8) / 4 / count)
  return { sampleRate, channels: Array.from({ length: count }, (_, i) => new Float32Array(copy.buffer, 8 + i * n * 4, n).slice()) }
}

export async function packProject(p: Project): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = { 'song.json': strToU8(JSON.stringify(p, null, 2)) }
  for (const id of audioIds(p)) {
    for (const kind of ['raw', 'out'] as const) {
      const a = await getAudio(id, kind)
      if (a) files[`audio/${id}.${kind}.f32`] = pack(a)
    }
    const score = await getExtra(id, 'score')
    if (score) files[`audio/${id}.score.json`] = strToU8(JSON.stringify(score))
  }
  return new Promise((resolve, reject) => zip(files, { level: 1 }, (err, data) => (err ? reject(err) : resolve(data))))
}

const MB = 1024 * 1024
/** The most a file may unpack to: hours of singing, but not enough to bring the app down. */
const MAX_SONG = 32 * MB
const MAX_AUDIO = 2048 * MB

/** Take only the entries Riff knows out of a zip, up to a size. */
function take(bytes: Uint8Array, wanted: (name: string) => boolean, limit: number): Promise<Record<string, Uint8Array>> {
  let size = 0
  const filter = (f: UnzipFileInfo) => {
    if (!wanted(f.name)) return false
    size += f.originalSize
    return size <= limit
  }
  return new Promise((resolve, reject) => unzip(bytes, { filter }, (err, data) => {
    if (size > limit) reject(new Error('That project file is too big for Riff to open.'))
    else if (err) reject(new Error("That file is damaged or isn't a Riff project."))
    else resolve(data)
  }))
}

const parse = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(strFromU8(bytes))
  } catch {
    return null
  }
}

/** Read a project file as a new song (its recordings are stored on the way). */
export async function unpackProject(bytes: Uint8Array): Promise<Project> {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b
  const song = isZip ? (await take(bytes, (n) => n === 'song.json', MAX_SONG))['song.json'] : bytes
  if (!song) throw new Error("That isn't a Riff project file.")
  const raw = parse(song)
  if (raw === null) throw new Error("That file is damaged or isn't a Riff project.")
  if (typeof raw !== 'object' || !('sections' in raw || 'tracks' in raw)) throw new Error("That isn't a Riff project file.")
  const { project, takes } = cloneProject(normalizeProject(raw))
  const known = new Set([...takes.keys()].flatMap((id) => [`audio/${id}.raw.f32`, `audio/${id}.out.f32`, `audio/${id}.score.json`]))
  const files: Record<string, Uint8Array> = isZip ? await take(bytes, (n) => known.has(n), MAX_AUDIO) : {}
  for (const [from, to] of takes) {
    for (const kind of ['raw', 'out'] as AudioKind[]) {
      // Files from this computer without audio inside can still borrow the original recording.
      const file = files[`audio/${from}.${kind}.f32`]
      const a = file ? unpack(file) : await getAudio(from, kind)
      if (a) await putAudio(to, kind, a)
    }
    const score = files[`audio/${from}.score.json`]
    // Without its words a generated voice still plays; it just can't sing them again.
    const value = score ? parse(score) : await getExtra(from, 'score')
    if (value) await putExtra(to, 'score', value)
  }
  return project
}
