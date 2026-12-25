// Resampling, mastering, measuring and writing files, away from the page.
import { encodeFlac } from '@shared/codecs/flac'
import { quantize } from '@shared/codecs/pcm'
import { tonalBalance } from '@shared/dsp/balance'
import { resample } from '@shared/dsp/resample'
import { LoudnessMeter, measureLoudness } from '@shared/loudness'
import { masterMix } from '@shared/master'
import type { AudioJobs, Finished, WorkerNote } from './audioJobs'
import { encodeWav } from './wav'

type Name = Exclude<keyof AudioJobs, 'mp3'>
type Progress = (done: number) => void

const jobs: { [K in Name]: (input: AudioJobs[K][0], progress: Progress) => AudioJobs[K][1] } = {
  resample: ({ channels, from, to }, progress) => toRate(channels, from, to, progress),
  finish({ channels, from, to, settings }, progress): Finished {
    const split = from === to ? 0 : 0.25
    const x = toRate(channels, from, to, (d) => progress(d * split))
    if (settings) {
      const report = masterMix(x, to, settings, (d) => progress(split + d * (1 - split)))
      return { channels: x, loudness: report.after, report, turnedDown: 0 }
    }
    // Whole-number files can't hold anything above full scale.
    let top = 0
    for (const c of x) for (let i = 0; i < c.length; i++) top = Math.max(top, Math.abs(c[i]))
    const turnedDown = top > 1 ? 20 * Math.log10(top) + 0.1 : 0
    if (turnedDown) for (const c of x) for (let i = 0; i < c.length; i++) c[i] *= 10 ** (-turnedDown / 20)
    return { channels: x, loudness: measureLoudness(x, to), report: null, turnedDown }
  },
  measure({ channels, sampleRate }) {
    const both = channels.length === 1 ? [channels[0], channels[0]] : channels
    const meter = new LoudnessMeter(sampleRate, both.length)
    meter.push(both)
    return { loudness: measureLoudness(channels, sampleRate), balance: tonalBalance(channels, sampleRate), shortTerm: meter.shortTerm() }
  },
  encode({ channels, sampleRate, format, tags }, progress) {
    if (format === 'wav16' || format === 'wav24') return encodeWav(channels, sampleRate, format === 'wav16' ? 16 : 24, format === 'wav16')
    const names = { TITLE: tags.title ?? '', ARTIST: tags.artist ?? '' }
    const bits = format === 'flac16' ? 16 : 24
    return encodeFlac(channels.map((c, i) => quantize([c], bits, bits === 16, i + 1)[0]), sampleRate, bits, names, progress)
  }
}

function toRate(channels: Float32Array[], from: number, to: number, progress: Progress): Float32Array[] {
  return channels.map((c, i) => {
    const y = resample(c, from, to)
    progress((i + 1) / channels.length)
    return y
  })
}

const post = (note: WorkerNote, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(note, transfer)

self.onmessage = (e: MessageEvent<{ name: Name; input: never }>) => {
  try {
    const result: unknown = jobs[e.data.name](e.data.input, (progress) => post({ progress }))
    const found = result instanceof Uint8Array ? [result] : Array.isArray(result) ? result : ((result as Partial<Finished>).channels ?? [])
    post({ result }, [...new Set((found as Float32Array[]).map((x) => x.buffer))])
  } catch (err) {
    post({ error: err instanceof Error ? err.message : String(err) })
  }
}
