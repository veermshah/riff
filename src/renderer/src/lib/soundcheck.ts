import * as Tone from 'tone'
import { measureLatency, testSweep, type LatencyResult } from '@shared/dsp/latency'
import { noiseFloor, toDb } from '@shared/dsp/level'
import type { AudioPrefs } from './audioDevices'
import { nativeContext } from './audioDevices'
import { Mic } from './mic'
import { Tape } from './takeWriter'

/** Record from the microphone for a while, with nothing else going on. */
async function listen(p: AudioPrefs, seconds: number, during?: (startAt: number) => void): Promise<{ data: Float32Array; sampleRate: number }> {
  const mic = new Mic()
  const tape = new Tape()
  mic.onChunk = (c) => tape.add(c)
  await mic.open(p)
  try {
    // Give the device a moment to settle.
    const from = nativeContext().currentTime + 0.4
    during?.(from)
    const sr = mic.sampleRate
    const end = Math.round((from + seconds) * sr)
    const giveUp = performance.now() + (seconds + 4) * 1000
    while (tape.end < end) {
      if (performance.now() > giveUp) throw new Error('The microphone is not sending any sound. Pick another one and try again.')
      await new Promise((r) => setTimeout(r, 50))
    }
    return { data: tape.slice(Math.round(from * sr), end), sampleRate: sr }
  } finally {
    mic.close()
  }
}

function playBuffer(data: Float32Array, at: number, pan = 0) {
  const ctx = Tone.getContext()
  const raw = nativeContext()
  const buffer = raw.createBuffer(2, data.length, ctx.sampleRate)
  if (pan <= 0) buffer.copyToChannel(data as Float32Array<ArrayBuffer>, 0)
  if (pan >= 0) buffer.copyToChannel(data as Float32Array<ArrayBuffer>, 1)
  const src = raw.createBufferSource()
  src.buffer = buffer
  src.connect(raw.destination)
  src.start(at)
}

/** Play sweeps, record them back, and see how late they arrive. */
export async function testLatency(p: AudioPrefs): Promise<LatencyResult> {
  await Tone.start()
  const times = Array.from({ length: 8 }, (_, i) => 0.2 + i * 0.45)
  // Echo removal would take the test sound out too.
  const { data, sampleRate } = await listen({ ...p, listening: 'headphones' }, times.at(-1)! + 0.9, (from) => {
    const sweep = testSweep(Tone.getContext().sampleRate)
    for (const t of times) playBuffer(sweep, from + t)
  })
  return measureLatency(data, sampleRate, times)
}

export interface RoomNoise {
  db: number
  verdict: 'quiet' | 'fine' | 'noisy'
}

export async function testRoom(p: AudioPrefs): Promise<RoomNoise> {
  const { data, sampleRate } = await listen(p, 3)
  const db = Math.round(toDb(noiseFloor(data, sampleRate)))
  return { db, verdict: db < -58 ? 'quiet' : db < -46 ? 'fine' : 'noisy' }
}

/** A chime on the left, then on the right. */
export async function testSpeakers() {
  await Tone.start()
  const sr = Tone.getContext().sampleRate
  const chime = (hz: number) => Float32Array.from({ length: Math.round(sr * 0.6) }, (_, i) => 0.3 * Math.exp((-6 * i) / sr) * Math.min(1, i / 100) * Math.sin((2 * Math.PI * hz * i) / sr))
  const now = nativeContext().currentTime + 0.05
  playBuffer(chime(523), now, -1)
  playBuffer(chime(659), now + 0.7, 1)
}
