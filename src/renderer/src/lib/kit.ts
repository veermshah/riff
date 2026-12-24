import { Zip, ZipPassThrough } from 'fflate'
import { DISTRIBUTOR, kitFiles, kitSheet } from '@shared/kit'
import type { Project } from '@shared/project'
import type { People } from '@shared/release'
import type { Control } from './audioJobs'
import { encodeAudio } from './encode'
import type { Master } from './master'

/** Sound, cover and details for a distributor, in one zip. */
export async function makeKit(song: Project, people: People, cover: Blob, { audio }: Master, now: string, { signal, onProgress = () => {} }: Control = {}): Promise<Uint8Array> {
  const { format } = DISTRIBUTOR[song.release.distributor].audio
  // Distributors want two channels, also when both are the same.
  const stereo = audio.channels.length === 1 ? { ...audio, channels: [audio.channels[0], audio.channels[0]] } : audio
  const sound = await encodeAudio(stereo, format, { tags: { title: song.title, artist: song.release.artist }, signal, onProgress: (d) => onProgress(d * 0.95) })
  const [soundName, coverName, sheetName] = kitFiles(song)
  // The mark at the front tells every text editor which alphabet this is.
  const sheet = new TextEncoder().encode(`\ufeff${kitSheet(song, people, now)}`)
  const files: [string, Uint8Array][] = [[soundName, sound], [coverName, new Uint8Array(await cover.arrayBuffer())], [sheetName, sheet]]

  const pieces: Uint8Array[] = []
  const zip = new Zip((err, piece) => {
    if (err) throw err
    pieces.push(piece)
  })
  for (const [name, bytes] of files) {
    signal?.throwIfAborted()
    const entry = new ZipPassThrough(name)
    zip.add(entry)
    entry.push(bytes, true)
  }
  zip.end()
  const out = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of pieces) {
    out.set(p, at)
    at += p.length
  }
  onProgress(1)
  return out
}
