// Lines generated music up with the song. Both sides are reduced to "how much
// starts right now" every 5 ms, in three pitch ranges, and compared a few
// seconds at a time. Where the best match keeps moving, the tempo is different.

/** Frames per second of an onset curve. */
export const ONSET_RATE = 200
const WINDOW = 6 * ONSET_RATE
const HOP = 3 * ONSET_RATE

/** Low, middle and high onset strength. */
export type Onsets = [Float32Array, Float32Array, Float32Array]

export interface Match {
  /** Where the song's first beat is in the audio, in seconds. Negative when the audio starts late. */
  start: number
  /** Audio seconds per song second; 1 when the tempo is the same. */
  stretch: number
  /** 0..1, how alike the two are at the best match. */
  likeness: number
  /** Typical distance from the beat once lined up, in seconds. */
  looseness: number
}

/** A biquad run over the signal in place. */
function filter(x: Float32Array, sampleRate: number, type: 'low' | 'high', hz: number): Float32Array {
  const w = (2 * Math.PI * Math.min(hz, sampleRate * 0.45)) / sampleRate
  const cos = Math.cos(w)
  const alpha = Math.sin(w) / Math.SQRT2
  const a0 = 1 + alpha
  const k = type === 'low' ? 1 - cos : 1 + cos
  const b0 = k / 2 / a0
  const b1 = (type === 'low' ? k : -k) / a0
  const a1 = (-2 * cos) / a0
  const a2 = (1 - alpha) / a0
  const y = new Float32Array(x.length)
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v
    y[i] = v
  }
  return y
}

function rises(x: Float32Array, sampleRate: number): Float32Array {
  const per = sampleRate / ONSET_RATE
  const n = Math.floor(x.length / per)
  const level = new Float32Array(n)
  let mean = 0
  for (let i = 0; i < n; i++) {
    const from = Math.round(i * per)
    const to = Math.round((i + 1) * per)
    let e = 0
    for (let j = from; j < to; j++) e += x[j] * x[j]
    level[i] = Math.sqrt(e / (to - from))
    mean += level[i] / n
  }
  // Loudness as the ear hears it, relative to the piece, so quiet verses count too.
  const out = new Float32Array(n)
  const loud = (i: number) => Math.log1p((20 * level[i]) / (mean + 1e-9))
  for (let i = 2; i < n; i++) out[i] = Math.max(0, loud(i) - loud(i - 2))
  return out
}

/** Spread each onset over a few frames so a near miss still matches a little. */
function soften(x: Float32Array): Float32Array {
  const shape = [0.1, 0.35, 0.7, 1, 0.7, 0.35, 0.1]
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) {
    if (!x[i]) continue
    for (let k = -3; k <= 3; k++) if (i + k >= 0 && i + k < out.length) out[i + k] += x[i] * shape[k + 3]
  }
  return out
}

export function onsetsOf(channels: Float32Array[], sampleRate: number): Onsets {
  const mono = new Float32Array(channels[0]?.length ?? 0)
  for (const c of channels) for (let i = 0; i < mono.length; i++) mono[i] += c[i] / channels.length
  const low = filter(mono, sampleRate, 'low', 150)
  const high = filter(mono, sampleRate, 'high', 2500)
  const mid = mono.map((v, i) => v - low[i] - high[i])
  return [low, mid, high].map((b) => soften(rises(b, sampleRate))) as Onsets
}

/** Onsets of an imaginary metronome: what music in this tempo tends to do in every bar of four. */
export function gridOnsets(seconds: number, bpm: number): Onsets {
  const n = Math.ceil(seconds * ONSET_RATE)
  const out = [0, 0, 0].map(() => new Float32Array(n)) as Onsets
  const eighth = 30 / bpm
  // Kick and chord changes on the one, snare on two and four, hats in between.
  const pattern = [[1, 0, 0.35, 0.1, 0.6, 0, 0.35, 0.1], [1, 0.2, 0.8, 0.2, 0.6, 0.2, 0.8, 0.2], [0.6, 0.45, 0.8, 0.45, 0.6, 0.45, 0.8, 0.45]]
  for (let i = 0; i * eighth < seconds; i++) {
    const at = Math.round(i * eighth * ONSET_RATE)
    if (at < n) pattern.forEach((p, band) => { out[band][at] = p[i % 8] })
  }
  return out.map(soften) as Onsets
}

/** How alike a stretch of the song is to the audio at every shift from -max to max frames. */
function compare(song: Float32Array, audio: Float32Array, from: number, max: number): Float32Array {
  const out = new Float32Array(2 * max + 1)
  const n = Math.min(WINDOW, song.length - from)
  let sm = 0
  for (let i = 0; i < n; i++) sm += song[from + i] / n
  let ss = 0
  for (let i = 0; i < n; i++) ss += (song[from + i] - sm) ** 2
  if (ss < 1e-6) return out
  for (let lag = -max; lag <= max; lag++) {
    const base = from + lag
    if (base < 0 || base + n > audio.length) continue
    let sum = 0, sq = 0, cross = 0
    for (let i = 0; i < n; i++) {
      const v = audio[base + i]
      sum += v
      sq += v * v
      cross += (song[from + i] - sm) * v
    }
    const spread = sq - (sum * sum) / n
    if (spread > 1e-6) out[lag + max] = cross / Math.sqrt(ss * spread)
  }
  return out
}

const at = (curve: Float32Array, x: number) => {
  const i = Math.floor(x)
  if (i < 0 || i + 1 >= curve.length) return 0
  return curve[i] + (curve[i + 1] - curve[i]) * (x - i)
}

const median = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : 0)

/** Weighted straight line through points. */
function line(points: { t: number; v: number; w: number }[]): [number, number] {
  const w = points.reduce((s, p) => s + p.w, 0)
  const mt = points.reduce((s, p) => s + p.t * p.w, 0) / w
  const mv = points.reduce((s, p) => s + p.v * p.w, 0) / w
  const tt = points.reduce((s, p) => s + p.w * (p.t - mt) ** 2, 0)
  const slope = tt > 1 ? points.reduce((s, p) => s + p.w * (p.t - mt) * (p.v - mv), 0) / tt : 0
  return [mv - slope * mt, slope]
}

/**
 * Find where the song sits in the audio.
 * `reach` is how far apart they may start, `bend` how far apart the tempos may be (0.03 is 3%).
 */
export function matchOnsets(song: Onsets, audio: Onsets, reach: number, bend = 0.03): Match | null {
  const length = Math.min(song[0].length, audio[0].length)
  const seconds = length / ONSET_RATE
  if (seconds < 3) return null
  const slack = Math.ceil((reach + bend * seconds) * ONSET_RATE)
  const max = Math.min(slack, 8 * ONSET_RATE)
  const curves: { t: number; curve: Float32Array }[] = []
  for (let from = 0; from === 0 || from + WINDOW * 0.6 < length; from += HOP) {
    const curve = new Float32Array(2 * max + 1)
    let bands = 0
    song.forEach((band, b) => {
      const c = compare(band, audio[b], from, max)
      if (!c.some((v) => v !== 0)) return
      bands++
      for (let i = 0; i < c.length; i++) curve[i] += c[i]
    })
    if (!bands) continue
    for (let i = 0; i < curve.length; i++) curve[i] /= bands
    curves.push({ t: (from + Math.min(WINDOW, length - from) / 2) / ONSET_RATE, curve })
  }
  if (!curves.length) return null

  // Try every start and tempo; the right pair makes all the pieces agree.
  const step = Math.min(0.005, 0.012 / Math.max(1, seconds / 2))
  const bends = Math.ceil(bend / step)
  const reachFrames = Math.ceil(reach * ONSET_RATE)
  let best = { score: -1, start: 0, bend: 0 }
  for (let b = -bends; b <= bends; b++) {
    const slope = b * step
    for (let s = -reachFrames; s <= reachFrames; s++) {
      let score = 0
      for (const { t, curve } of curves) score += at(curve, s + slope * t * ONSET_RATE + max)
      score /= curves.length
      // With nothing to choose between them, the same tempo is the better guess.
      score -= Math.abs(slope) * 0.2
      if (score > best.score) best = { score, start: s, bend: slope }
    }
  }

  // Then look closely around that, piece by piece, for what lies between the frames.
  const points = curves.flatMap(({ t, curve }) => {
    const guess = Math.round(best.start + best.bend * t * ONSET_RATE + max)
    let peak = guess
    for (let i = guess - 6; i <= guess + 6; i++) if ((curve[i] ?? -1) > (curve[peak] ?? -1)) peak = i
    const [l, c, r] = [curve[peak - 1] ?? 0, curve[peak] ?? 0, curve[peak + 1] ?? 0]
    if (c < 0.1) return []
    const curvature = l - 2 * c + r
    const fine = curvature < 0 ? (0.5 * (l - r)) / curvature : 0
    return [{ t, v: (peak + Math.max(-0.5, Math.min(0.5, fine)) - max) / ONSET_RATE, w: c * c }]
  })
  let start = best.start / ONSET_RATE
  let slope = best.bend
  let looseness = 0.05
  if (points.length) {
    let fit = line(points)
    const off = (f: [number, number]) => points.map((p) => Math.abs(p.v - f[0] - f[1] * p.t))
    const limit = Math.max(0.008, 3 * median(off(fit)))
    const near = points.filter((p) => Math.abs(p.v - fit[0] - fit[1] * p.t) <= limit)
    if (near.length >= 2) fit = line(near)
    ;[start, slope] = fit
    looseness = median(off(fit))
  }
  return { start, stretch: 1 + slope, likeness: Math.max(0, best.score), looseness }
}

export type Verdict = 'on' | 'drifts' | 'unsure'

export interface Placement {
  verdict: Verdict
  /** Seconds to drop from the start of the audio; negative to add silence. */
  trim: number
  /** Play the audio this much faster to keep the song's tempo. 1 leaves it alone. */
  speed: number
  /** How far it strays from the beat by the end if nothing is done, in seconds. */
  drift: number
}

/** Speeding up by this much moves the pitch five hundredths of a semitone, which nobody hears. */
const SILENT_SPEED = 0.003
/** Drums land this far apart in a tight live band. */
const TIGHT = 0.015

/** What to do with a match to put the audio on the song's beat. */
export function placeMatch(m: Match | null, seconds: number, minLikeness = 0.2): Placement {
  if (!m || m.likeness < minLikeness || m.looseness > 0.03) return { verdict: 'unsure', trim: 0, speed: 1, drift: 0 }
  const bend = m.stretch - 1
  const drift = bend * seconds
  if (Math.abs(drift) <= TIGHT) return { verdict: 'on', trim: m.start + drift / 2, speed: 1, drift }
  if (Math.abs(bend) <= SILENT_SPEED) return { verdict: 'on', trim: m.start, speed: m.stretch, drift }
  return { verdict: 'drifts', trim: m.start, speed: 1, drift }
}

/** Read a channel from `trim` seconds on at another speed, `length` samples of it. Silence outside the audio. */
export function cutAndSpeed(x: Float32Array, sampleRate: number, trim: number, speed: number, length: number): Float32Array {
  const out = new Float32Array(length)
  const first = trim * sampleRate
  if (speed === 1) {
    const from = Math.round(first)
    const a = Math.max(0, from)
    const b = Math.min(x.length, from + length)
    if (b > a) out.set(x.subarray(a, b), a - from)
    return out
  }
  // Windowed sinc, 16 points either side.
  const HALF = 16
  for (let i = 0; i < length; i++) {
    const p = first + i * speed
    const c = Math.floor(p)
    if (c < -HALF || c > x.length + HALF) continue
    let sum = 0
    for (let j = c - HALF + 1; j <= c + HALF; j++) {
      if (j < 0 || j >= x.length) continue
      const d = p - j
      const w = 0.5 + 0.5 * Math.cos((Math.PI * d) / HALF)
      sum += x[j] * w * (Math.abs(d) < 1e-9 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d))
    }
    out[i] = sum
  }
  return out
}
