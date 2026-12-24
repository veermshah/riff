import { Zip, ZipPassThrough } from 'fflate'
import { safeName } from '@shared/files'
import { stepSeconds, totalSteps, type Project } from '@shared/project'
import type { Control } from './audioJobs'
import { encodeAudio } from './encode'
import { FILE_RATE, heardIn, renderProject } from './render'

export interface Stems {
  zip: Uint8Array
  count: number
  format: 'wav24' | 'flac'
  /** How far every stem was turned down so none of them clips, dB. */
  turnedDown: number
}

/** Past this many bytes of WAV, stems are written as FLAC instead. */
const LARGE = 700e6
const TAIL = 3

const breathe = () => new Promise((r) => setTimeout(r, 0))

/**
 * One file per channel, all as long as the song and starting at its first bar.
 * Played together they are the unmastered mix.
 */
export async function renderStems(song: Project, takes: ReadonlyMap<string, AudioBuffer>, { signal, onProgress = () => {} }: Control = {}): Promise<Stems> {
  const { parts, lanes } = heardIn(song)
  const channels = [...parts, ...lanes]
  if (!channels.length) throw new Error('Everything is muted, so there are no stems to save.')
  const seconds = totalSteps(song) * stepSeconds(song.bpm) + TAIL
  const format = channels.length * seconds * FILE_RATE * 6 > LARGE ? 'flac' : 'wav24'

  // A single channel hardly ever clips. When one does, all start over a little lower, so they still add up.
  for (let turnedDown = 0; ;) {
    const done = await attempt(turnedDown)
    if ('zip' in done) return { ...done, count: channels.length, format, turnedDown }
    turnedDown += done.over + 0.1
  }

  async function attempt(turnedDown: number): Promise<{ zip: Uint8Array } | { over: number }> {
    const chunks: Uint8Array[] = []
    let failed: Error | null = null
    const zip = new Zip((err, chunk) => {
      if (err) failed = err
      else chunks.push(chunk)
    })
    const gain = 10 ** (-turnedDown / 20)
    for (const [i, x] of channels.entries()) {
      const audio = await renderProject(song, takes, { only: [x.id], tail: TAIL, signal, onProgress: (d) => onProgress((i + d * 0.9) / channels.length) })
      let top = 0
      for (const c of audio.channels) {
        for (let k = 0; k < c.length; k++) {
          c[k] *= gain
          if (c[k] > top) top = c[k]
          else if (-c[k] > top) top = -c[k]
        }
      }
      if (top > 1) return { over: 20 * Math.log10(top) }
      const file = await encodeAudio(audio, format, { tags: { title: x.name, artist: song.release.artist }, last: true, signal })
      const entry = new ZipPassThrough(`${String(i + 1).padStart(2, '0')} ${safeName(x.name)}.${format === 'flac' ? 'flac' : 'wav'}`)
      zip.add(entry)
      for (let at = 0; at < file.length; at += 4e6) {
        entry.push(file.slice(at, at + 4e6), at + 4e6 >= file.length)
        await breathe()
      }
    }
    zip.end()
    if (failed) throw failed
    const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0))
    let at = 0
    for (const c of chunks.splice(0)) {
      out.set(c, at)
      at += c.length
    }
    return { zip: out }
  }
}
