// Loudness the way streaming services measure it (ITU-R BS.1770, EBU R128).

/** Second-order filter coefficients, a0 = 1. */
interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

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

const lufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity)

/** Power of every 100 ms step per window of `window` steps, all channels together. */
function windowPowers(channels: Float32Array[], sr: number, window: number): number[] {
  const step = Math.round(sr * 0.1)
  const steps = Math.floor((channels[0]?.length ?? 0) / step)
  const sums = new Float64Array(steps)
  for (const x of channels) {
    const [s, h] = kWeighting(sr)
    let [x1, x2, y1, y2, z1, z2] = [0, 0, 0, 0, 0, 0]
    for (let i = 0; i < steps; i++) {
      let sum = 0
      for (let j = i * step; j < (i + 1) * step; j++) {
        const y = s.b0 * x[j] + s.b1 * x1 + s.b2 * x2 - s.a1 * y1 - s.a2 * y2
        const z = h.b0 * y + h.b1 * y1 + h.b2 * y2 - h.a1 * z1 - h.a2 * z2
        x2 = x1; x1 = x[j]; y2 = y1; y1 = y; z2 = z1; z1 = z
        sum += z * z
      }
      sums[i] += sum
    }
  }
  const out: number[] = []
  for (let i = 0; i + window <= steps; i++) {
    let p = 0
    for (let j = i; j < i + window; j++) p += sums[j]
    out.push(p / (window * step))
  }
  return out
}

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / (x.length || 1)

function gated(powers: number[], relative: number): number[] {
  const loud = powers.filter((p) => lufs(p) > -70)
  const gate = lufs(mean(loud)) + relative
  return loud.filter((p) => lufs(p) > gate)
}

/** 48-tap interpolator, four phases: finds peaks that fall between samples. */
const PHASES = (() => {
  const taps = 48
  return Array.from({ length: 4 }, (_, ph) => Float32Array.from({ length: taps / 4 }, (_, k) => {
    const n = k * 4 + ph - (taps - 1) / 2
    const w = 0.5 + 0.5 * Math.cos((2 * Math.PI * n) / taps)
    const t = (Math.PI * n) / 4
    return (t === 0 ? 1 : Math.sin(t) / t) * w
  }))
})()

/** Highest level the signal really reaches once it is turned back into sound, linear. */
export function truePeak(channels: Float32Array[]): number {
  let m = 0
  for (const x of channels) {
    for (let i = 0; i < x.length; i++) {
      const a = Math.abs(x[i])
      if (a > m) m = a
    }
    // Only neighbourhoods that are already loud can hide a higher peak.
    for (let i = 0; i < x.length; i++) {
      if (Math.abs(x[i]) < m * 0.5) continue
      for (const h of PHASES) {
        let v = 0
        for (let k = 0; k < h.length; k++) v += h[k] * (x[i + 6 - k] ?? 0)
        if (v < 0) v = -v
        if (v > m) m = v
      }
    }
  }
  return m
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
  const momentary = windowPowers(both, sampleRate, 4)
  const short = windowPowers(both, sampleRate, 30)
  const spread = gated(short, -20).map(lufs).sort((a, b) => a - b)
  const at = (q: number) => spread[Math.min(spread.length - 1, Math.round(q * (spread.length - 1)))] ?? 0
  return {
    integrated: lufs(mean(gated(momentary, -10))),
    shortTermMax: Math.max(-Infinity, ...short.map(lufs)),
    range: spread.length ? at(0.95) - at(0.1) : 0,
    truePeak: 20 * Math.log10(Math.max(1e-9, truePeak(channels)))
  }
}

/** Weighted power of every 0.4 seconds, one reading each tenth of a second, for following loudness through a song. */
export const powerCurve = (channels: Float32Array[], sampleRate: number): number[] => windowPowers(channels, sampleRate, 4)
export const powerToLufs = lufs
