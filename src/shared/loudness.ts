// Loudness the way streaming services measure it (ITU-R BS.1770, EBU R128).

import type { Biquad } from './dsp/biquad'
import { truePeak } from './dsp/truePeak'

/** The two K-weighting filters, worked out for any sample rate. */
function kWeighting(sr: number): [Biquad, Biquad] {
  const shelf = (() => {
    const [f0, G, Q] = [1681.974450955533, 3.999843853973347, 0.7071752369554196]
    const K = Math.tan((Math.PI * f0) / sr)
    const Vh = 10 ** (G / 20)
    const Vb = Vh ** 0.4996667741545416
    const a0 = 1 + K / Q + K * K
    return { b0: (Vh + (Vb * K) / Q + K * K) / a0, b1: (2 * (K * K - Vh)) / a0, b2: (Vh - (Vb * K) / Q + K * K) / a0, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 }
  })()
  const highpass = (() => {
    const [f0, Q] = [38.13547087602444, 0.5003270373238773]
    const K = Math.tan((Math.PI * f0) / sr)
    const a0 = 1 + K / Q + K * K
    return { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 }
  })()
  return [shelf, highpass]
}

export const lufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity)

/** Adds up loudness as sound comes in, one tenth of a second at a time. */
export class LoudnessMeter {
  /** Power of every finished tenth of a second, all channels together. */
  readonly steps: number[] = []
  private filters: [Biquad, Biquad]
  private state: Float64Array[]
  private size: number
  private n = 0
  private sum = 0

  constructor(sampleRate: number, channels = 2) {
    this.filters = kWeighting(sampleRate)
    this.state = Array.from({ length: channels }, () => new Float64Array(4))
    this.size = Math.round(sampleRate * 0.1)
  }

  push(channels: Float32Array[], n = channels[0].length) {
    for (let from = 0; from < n;) {
      const to = Math.min(n, from + this.size - this.n)
      for (let c = 0; c < this.state.length; c++) this.sum += this.add(channels[c], from, to, this.state[c])
      this.n += to - from
      from = to
      if (this.n < this.size) return
      this.steps.push(this.sum / this.size)
      this.n = this.sum = 0
    }
  }

  private add(x: Float32Array, from: number, to: number, z: Float64Array): number {
    const [s, h] = this.filters
    let [s1, s2, h1, h2] = z
    let sum = 0
    for (let i = from; i < to; i++) {
      const v = x[i]
      const y = s.b0 * v + s1
      s1 = s.b1 * v - s.a1 * y + s2
      s2 = s.b2 * v - s.a2 * y
      const w = y + h1
      h1 = -2 * y - h.a1 * w + h2
      h2 = y - h.a2 * w
      sum += w * w
    }
    z[0] = Math.abs(s1) < 1e-20 ? 0 : s1
    z[1] = Math.abs(s2) < 1e-20 ? 0 : s2
    z[2] = Math.abs(h1) < 1e-20 ? 0 : h1
    z[3] = Math.abs(h2) < 1e-20 ? 0 : h2
    return sum
  }

  /** Average power of every stretch of `count` steps. */
  private windows(count: number): number[] {
    const out: number[] = []
    for (let i = count; i <= this.steps.length; i++) {
      let p = 0
      for (let j = i - count; j < i; j++) p += this.steps[j]
      out.push(p / count)
    }
    return out
  }

  /** The whole of it, LUFS. */
  integrated = () => lufs(mean(gated(this.windows(4), -10)))
  shortTerm = () => this.windows(30).map(lufs)

  /** Difference between quiet and loud parts, LU. */
  range(): number {
    const spread = gated(this.windows(30), -20).map(lufs).sort((a, b) => a - b)
    const at = (q: number) => spread[Math.min(spread.length - 1, Math.round(q * (spread.length - 1)))] ?? 0
    return spread.length ? at(0.95) - at(0.1) : 0
  }
}

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / (x.length || 1)

function gated(powers: number[], relative: number): number[] {
  const loud = powers.filter((p) => lufs(p) > -70)
  const gate = lufs(mean(loud)) + relative
  return loud.filter((p) => lufs(p) > gate)
}

export interface Loudness {
  /** Whole-song loudness, LUFS. -Infinity for silence. */
  integrated: number
  /** Loudest 3 seconds, LUFS. */
  shortTermMax: number
  /** Difference between quiet and loud parts, LU. */
  range: number
  /** dBTP */
  truePeak: number
}

export function measureLoudness(channels: Float32Array[], sampleRate: number): Loudness {
  // A mono file plays from both speakers, so it counts twice.
  const both = channels.length === 1 ? [channels[0], channels[0]] : channels
  const meter = new LoudnessMeter(sampleRate, both.length)
  meter.push(both)
  return {
    integrated: meter.integrated(),
    shortTermMax: meter.shortTerm().reduce((a, b) => Math.max(a, b), -Infinity),
    range: meter.range(),
    truePeak: 20 * Math.log10(Math.max(1e-9, truePeak(channels)))
  }
}
