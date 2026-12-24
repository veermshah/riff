// Moves the pitch of a voice without changing its timing or its vowels.
//
// A voice is a row of pulses, each ringing through the mouth. We find every
// pulse, cut the sound into overlapping pieces centred on them, and lay the
// pieces out again closer together or further apart. The pieces themselves
// are untouched, so the ringing (the vowel, and who is singing) stays. Where
// nothing moves, the pieces add up to exactly the original.

import { decimate, pitchAt, type PitchTrack } from './pitch'
import { runs } from './notes'

/** Where the vocal folds snap shut: sample positions, one list per voiced stretch. */
export type Pulses = Float64Array[]

// ---------------------------------------------------------------------------
// Finding the pulses
// ---------------------------------------------------------------------------

/** What is left of the voice once the ringing of the mouth is predicted away: mostly the pulses. */
function excitation(x: Float32Array, sr: number): Float32Array {
  const order = Math.round(sr / 1000) + 2
  const hop = Math.round(0.01 * sr)
  const win = 3 * hop
  const out = new Float32Array(x.length)
  const w = Float32Array.from({ length: win }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / win))
  const seg = new Float64Array(win)
  const r = new Float64Array(order + 1)
  const a = new Float64Array(order + 1)
  const b = new Float64Array(order + 1)
  for (let o = 0; o < x.length; o += hop) {
    for (let i = 0; i < win; i++) seg[i] = (x[o - hop + i] ?? 0) * w[i]
    for (let k = 0; k <= order; k++) {
      let s = 0
      for (let i = k; i < win; i++) s += seg[i] * seg[i - k]
      r[k] = s
    }
    r[0] = r[0] * 1.0001 + 1e-9
    a.fill(0)
    a[0] = 1
    let e = r[0]
    for (let k = 1; k <= order; k++) {
      let s = r[k]
      for (let j = 1; j < k; j++) s += a[j] * r[k - j]
      const q = -s / e
      b.set(a)
      for (let j = 1; j < k; j++) a[j] = b[j] + q * b[k - j]
      a[k] = q
      e *= 1 - q * q
    }
    for (let i = o; i < Math.min(x.length, o + hop); i++) {
      let s = 0
      for (let j = 0; j <= order && j <= i; j++) s += a[j] * x[i - j]
      out[i] = s
    }
  }
  return out
}

/** Places tried inside each period. */
const BINS = 32

export function findPulses(samples: Float32Array, sampleRate: number, track: PitchTrack): Pulses {
  const factor = Math.max(1, Math.round(sampleRate / 16000))
  const sr = sampleRate / factor
  const x = decimate(samples, factor)
  const e = excitation(x, sr)
  // The snap is the sharp side of the wave. Which way up it is depends on the microphone.
  let skew = 0
  for (const v of e) skew += v * v * v
  const strength = new Float32Array(e.length)
  for (let i = 1; i < e.length - 1; i++) strength[i] = Math.max(0, Math.sign(skew) * (e[i - 1] * 0.25 + e[i] * 0.5 + e[i + 1] * 0.25))

  const out: Pulses = []
  let free = 0
  const all = runs(track.f0)
  all.forEach(([a, b], n) => {
    const from = (track.offset + (a - 0.5) * track.hop) * sr
    const to = (track.offset + (b - 0.5) * track.hop) * sr
    const next = all[n + 1] ? (track.offset + (all[n + 1][0] - 0.5) * track.hop) * sr : x.length
    const rough = follow(strength, track, sr, from, to)
    if (rough.length < 3) return
    const fine = align(samples, sampleRate, rough.map((v) => v * factor))
    const marks = extend(samples, fine, free, next * factor)
    if (marks.length < 4) return
    free = marks[marks.length - 1] + (marks[marks.length - 1] - marks[marks.length - 2])
    out.push(Float64Array.from(marks))
  })
  return out
}

/** One mark per period, on the strongest pulse, without ever hopping to a different spot in the period. */
function follow(strength: Float32Array, track: PitchTrack, sr: number, from: number, to: number): number[] {
  const grid: number[] = []
  const period: number[] = []
  for (let t = from; t < to;) {
    const hz = pitchAt(track, t / sr) || pitchAt(track, (t + (t < (from + to) / 2 ? 1 : -1) * track.hop * sr) / sr)
    if (!hz) { t += 1; continue }
    grid.push(t)
    period.push(sr / hz)
    t += sr / hz
  }
  const K = grid.length
  if (K < 3) return []
  const back = new Int8Array(K * BINS)
  let score = new Float64Array(BINS)
  let next = new Float64Array(BINS)
  const local = new Float64Array(BINS)
  for (let k = 0; k < K; k++) {
    const T = period[k]
    let top = 1e-9
    for (let b = 0; b < BINS; b++) {
      // Loudest point in this slice of the period.
      const p = grid[k] + (b / BINS) * T
      let v = 0
      for (let i = Math.floor(p); i <= Math.ceil(p + T / BINS); i++) v = Math.max(v, strength[i] ?? 0)
      local[b] = v
      top = Math.max(top, v)
    }
    for (let b = 0; b < BINS; b++) {
      let best = -Infinity, move = 0
      for (let d = -2; d <= 2; d++) {
        const c = score[(b - d + BINS) % BINS] - 0.12 * d * d
        if (c > best) { best = c; move = d }
      }
      next[b] = best + local[b] / top
      back[k * BINS + b] = move
    }
    ;[score, next] = [next, score]
  }
  let at = 0
  for (let b = 1; b < BINS; b++) if (score[b] > score[at]) at = b
  // Walking back, `at` may run past either end of the period; keep counting.
  const marks: number[] = []
  for (let k = K - 1; k >= 0; k--) {
    marks.push(grid[k] + ((at + 0.5) / BINS) * period[k])
    at -= back[k * BINS + (((at % BINS) + BINS) % BINS)]
  }
  return marks.reverse().filter((m) => m >= from - period[0] / 2 && m < to + period[K - 1] / 2)
}

/**
 * Settle the marks so that each one sits on the same spot of its wave as the
 * one before. Neighbouring periods are laid over each other to find their
 * exact distance, and the marks keep those distances while leaning gently
 * towards the pulses.
 */
function align(x: Float32Array, sampleRate: number, marks: number[]): number[] {
  const factor = Math.max(1, Math.round(sampleRate / 24000))
  const K = marks.length
  const gap = new Float64Array(K)
  const trust = new Float64Array(K)
  const r = new Float64Array(64)
  for (let k = 0; k + 1 < K; k++) {
    const T = marks[k + 1] - marks[k]
    const reach = Math.min(30, Math.max(3, Math.ceil((T * 0.06) / factor)))
    const half = Math.round(T * 0.6)
    const at = Math.round(marks[k])
    const guess = Math.round(T)
    let best = -1
    for (let d = -reach - 1; d <= reach + 1; d++) {
      const lag = guess + d * factor
      let c = 0, e = 1e-9
      for (let j = Math.max(0, at - half); j < at + half && j + lag < x.length; j += factor) {
        const u = x[j], v = x[j + lag]
        c += u * v
        e += u * u + v * v
      }
      r[d + reach + 1] = (2 * c) / e
    }
    for (let i = 1; i <= 2 * reach + 1; i++) if (r[i] >= r[i - 1] && r[i] > r[i + 1] && (best < 0 || r[i] > r[best])) best = i
    gap[k] = T
    if (best < 0) { trust[k] = 0.02; continue }
    const den = r[best - 1] - 2 * r[best] + r[best + 1]
    gap[k] = guess + (best - reach - 1 + (den < 0 ? (0.5 * (r[best - 1] - r[best + 1])) / den : 0)) * factor
    trust[k] = Math.max(0.02, r[best]) ** 4
  }
  // Least squares over the whole stretch: a chain, so one sweep each way solves it.
  const LEAN = 0.004
  const diag = new Float64Array(K)
  const rhs = new Float64Array(K)
  for (let k = 0; k < K; k++) {
    diag[k] = LEAN + (k ? trust[k - 1] : 0) + (k < K - 1 ? trust[k] : 0)
    rhs[k] = LEAN * marks[k] + (k ? trust[k - 1] * gap[k - 1] : 0) - (k < K - 1 ? trust[k] * gap[k] : 0)
  }
  for (let k = 1; k < K; k++) {
    const m = -trust[k - 1] / diag[k - 1]
    diag[k] += m * trust[k - 1]
    rhs[k] -= m * rhs[k - 1]
  }
  const out = new Array<number>(K)
  for (let k = K - 1; k >= 0; k--) out[k] = (rhs[k] + (k < K - 1 ? trust[k] * out[k + 1] : 0)) / diag[k]
  return out
}

/** Carry on for a few pulses past either end while the wave still repeats itself. */
function extend(x: Float32Array, marks: number[], free: number, next: number): number[] {
  const out = [...marks]
  const alike = (at: number, other: number, T: number) => {
    let c = 0, e = 1e-9
    const d = Math.round(other - at)
    for (let j = Math.round(at - T / 2); j < at + T / 2; j++) {
      const u = x[j] ?? 0, v = x[j + d] ?? 0
      c += u * v
      e += u * u + v * v
    }
    return (2 * c) / e
  }
  for (let n = 0; n < 4; n++) {
    const T = out[1] - out[0]
    if (out[0] - 2 * T < free || alike(out[0], out[0] - T, T) < 0.8) break
    out.unshift(out[0] - T)
  }
  for (let n = 0; n < 4; n++) {
    const last = out[out.length - 1]
    const T = last - out[out.length - 2]
    if (last + 2 * T > next || alike(last, last + T, T) < 0.8) break
    out.push(last + T)
  }
  return out
}

// ---------------------------------------------------------------------------
// Laying them out again
// ---------------------------------------------------------------------------

/** Which moment of the original is heard when. Has to run at normal speed outside voiced stretches. */
export interface TimeMap {
  /** Seconds of the original heard at a moment of the result. */
  source: (time: number) => number
  /** Where in the result a moment of the original goes. */
  place: (source: number) => number
  /** Seconds. */
  length: number
}

export interface Move {
  /** Semitones to add at a time (seconds into the original, and into the result). */
  shift: (time: number, at: number) => number
  /** Semitones to move the size of the voice: up is smaller and brighter. */
  formant?: number
  /** Seconds the result trails the original, for doubles. Has to be steady outside voiced stretches. */
  delay?: (time: number) => number
  /** Lays the sound out along other times altogether, for singing something longer than it was spoken. */
  time?: TimeMap
  onProgress?: (done: number) => void
}

const TAPS = 16
const PHASES = 512

/** Reads between samples: a table of short filters, one per fraction of a sample. */
function reader(cut: number): Float32Array {
  const t = new Float32Array((PHASES + 1) * TAPS)
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0
    for (let i = 0; i < TAPS; i++) {
      const d = i - (TAPS / 2 - 1) - p / PHASES
      const u = d / (TAPS / 2)
      const v = Math.abs(u) >= 1 ? 0 : (d === 0 ? cut : Math.sin(Math.PI * cut * d) / (Math.PI * d)) * (0.5 + 0.5 * Math.cos(Math.PI * u))
      t[p * TAPS + i] = v
      sum += v
    }
    for (let i = 0; i < TAPS; i++) t[p * TAPS + i] /= sum
  }
  return t
}
const PLAIN = reader(0.97)

export function layOut(x: Float32Array, sampleRate: number, pulses: Pulses, move: Move): Float32Array {
  const { time } = move
  const out = new Float32Array(time ? Math.round(time.length * sampleRate) : x.length)
  const late = (at: number) => (move.delay ? move.delay(at / sampleRate) * sampleRate : 0)
  const sourceOf = (at: number) => (time ? time.source(at / sampleRate) * sampleRate : at - late(at))
  const size = 2 ** ((move.formant ?? 0) / 12)
  const table = size > 1.001 ? reader(0.97 / size) : PLAIN
  // How much of the original is left: all of it between voiced stretches, none inside one.
  const keep = new Float32Array(out.length).fill(1)
  pulses.forEach((marks, n) => {
    move.onProgress?.(n / pulses.length)
    const K = marks.length
    const end = marks[K - 1]
    // Lay the new pulses out first: each distance is the voice's own, stretched or squeezed.
    const to: number[] = [time ? time.place(marks[0] / sampleRate) * sampleRate : marks[0] + late(marks[0])]
    const from: number[] = [0]
    let k = 0
    for (;;) {
      const at = to[to.length - 1]
      const source = sourceOf(at)
      while (k + 2 < K && marks[k + 1] <= source + 0.01) k++
      const T = marks[k + 1] - marks[k]
      const ratio = 2 ** (move.shift(source / sampleRate, at / sampleRate) / 12)
      const then = at + T / ratio
      const there = sourceOf(then)
      if (there > end + T * 0.5) break
      let j = k
      while (j + 1 < K && Math.abs(marks[j + 1] - there) <= Math.abs(marks[j] - there)) j++
      to.push(then)
      from.push(j)
      if (to.length > (time ? 400 : 20) * K) break
    }
    const J = to.length
    keep.fill(0, Math.max(0, Math.ceil(to[0])), Math.max(0, Math.floor(to[J - 1]) + 1))
    for (let j = 0; j < J; j++) {
      const m = from[j]
      const after = m + 1 < K ? marks[m + 1] - marks[m] : marks[m] - marks[m - 1]
      const before = m ? marks[m] - marks[m - 1] : after
      // More pulses a second carry more energy; the singer didn't get louder.
      const apart = j + 1 < J ? to[j + 1] - to[j] : after
      const gain = Math.sqrt(Math.min(4, apart / after))
      // A held sound is a few pulses drawn out. Each piece is a blend of the two
      // around its moment, so that one melts into the next without a step.
      const there = time ? sourceOf(to[j]) : marks[m]
      const other = there < marks[m] ? m - 1 : m + 1
      const share = time && j && j < J - 1 && other >= 0 && other < K ? Math.min(0.5, Math.abs(there - marks[m]) / Math.abs(marks[other] - marks[m])) : 0
      piece(x, marks[m], to[j], before, after, size, gain * (1 - share), table, out)
      if (share > 0.02) piece(x, marks[other], to[j], before, after, size, gain * share, table, out)
      if (!j) fade(keep, to[j], -before)
      if (j === J - 1) fade(keep, to[j], after)
    }
  })
  const moved = !!(move.delay || time)
  for (let i = 0; i < out.length; i++) {
    if (keep[i] > 0) out[i] += keep[i] * (x[moved ? Math.round(sourceOf(i)) : i] ?? 0)
  }
  return out
}

/** The original gives way to the first piece, and comes back after the last one. */
function fade(keep: Float32Array, at: number, width: number) {
  const a = Math.max(0, Math.ceil(Math.min(at, at + width)))
  const b = Math.min(keep.length - 1, Math.floor(Math.max(at, at + width)))
  for (let i = a; i <= b; i++) keep[i] *= 0.5 - 0.5 * Math.cos((Math.PI * (i - at)) / width)
}

/**
 * Copy the sound around one pulse to its new place. Each piece reaches exactly
 * to the pulses beside it, so at their own distance the pieces add up to one,
 * and at another the ringing of each still comes out whole.
 */
function piece(x: Float32Array, source: number, at: number, left: number, right: number, size: number, gain: number, table: Float32Array, out: Float32Array) {
  const a = Math.max(0, Math.ceil(at - left))
  const b = Math.min(out.length - 1, Math.floor(at + right))
  const jump = Math.round(source - at)
  const still = size === 1 && Math.abs(source - at - jump) < 1e-4
  for (let i = a; i <= b; i++) {
    const u = i - at
    const w = gain * (0.5 + 0.5 * Math.cos((Math.PI * u) / (u < 0 ? left : right)))
    if (still) {
      out[i] += w * (x[i + jump] ?? 0)
      continue
    }
    const p = source + u * size
    const whole = Math.floor(p)
    const o = Math.round((p - whole) * PHASES) * TAPS
    const base = whole - (TAPS / 2 - 1)
    if (base < 0 || base + TAPS > x.length) continue
    let s = 0
    for (let j = 0; j < TAPS; j++) s += x[base + j] * table[o + j]
    out[i] += w * s
  }
}
