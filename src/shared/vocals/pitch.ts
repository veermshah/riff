// Pitch tracking for one voice.
//
// Every 5 ms the sound is compared with itself a little later. Wherever the
// two match, that delay could be one period of the voice, so each moment gets
// several candidate pitches. The smoothest path through all of them wins,
// which is what stops the jumps to an octave above or below that picking the
// best match at each moment gives. The winning path is then measured again on
// a finer grid, centred exactly on its moment.

export interface PitchTrack {
  /** Seconds between frames. */
  hop: number
  /** Seconds from the start of the audio to the centre of frame 0. */
  offset: number
  /** Fundamental in Hz per frame, 0 where unvoiced (silence, breaths, consonants). */
  f0: Float32Array
  /** How alike neighbouring periods are, 0..1 per frame. */
  clarity?: Float32Array
  /** Loudness (RMS) per frame. */
  level?: Float32Array
}

export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440)
export const midiToHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12)

export interface PitchOptions {
  minHz?: number
  maxHz?: number
  /** Seconds between frames. */
  hop?: number
  /** Called now and then with how far along the work is, 0..1. */
  onProgress?: (done: number) => void
}

/** Low-pass and keep every nth sample. Sample i of the result sits at sample i * factor of the input. */
export function decimate(x: Float32Array, factor: number): Float32Array {
  if (factor <= 1) return x
  const M = 6 * factor
  const h = new Float32Array(2 * M + 1)
  let sum = 0
  for (let i = -M; i <= M; i++) {
    const u = (0.9 * i) / factor
    const v = (i === 0 ? 1 : Math.sin(Math.PI * u) / (Math.PI * u)) * (0.5 + 0.5 * Math.cos((Math.PI * i) / (M + 1)))
    h[i + M] = v
    sum += v
  }
  for (let i = 0; i < h.length; i++) h[i] /= sum
  const out = new Float32Array(Math.floor(x.length / factor))
  for (let i = 0; i < out.length; i++) {
    const o = i * factor - M
    let s = 0
    if (o >= 0 && o + h.length <= x.length) for (let j = 0; j < h.length; j++) s += x[o + j] * h[j]
    else for (let j = Math.max(0, -o); j < h.length && o + j < x.length; j++) s += x[o + j] * h[j]
    out[i] = s
  }
  return out
}

/** Take out rumble and any constant offset, which look the same at every delay. */
function highPass(x: Float32Array, sampleRate: number, hz: number): Float32Array {
  const out = new Float32Array(x.length)
  const a = Math.exp((-2 * Math.PI * hz) / sampleRate)
  let px = 0, y = 0, py = 0, z = 0
  for (let i = 0; i < x.length; i++) {
    y = a * (y + x[i] - px)
    px = x[i]
    z = a * (z + y - py)
    py = y
    out[i] = z
  }
  return out
}

/** Candidates kept per moment. */
const N = 8
/** Preference for the shorter of two periods that match about as well, per octave: firmer when breath blurs the match. */
const SHORTER = 0.04
const BLURRED = 0.1
/** Cost of moving an octave from one frame to the next. */
const LEAP = 1
/** Cost of starting or stopping to be pitched. */
const SWITCH = 0.12
/** Match a frame needs before it is worth calling pitched. */
const PITCHED = 0.52

export function detectPitch(samples: Float32Array, sampleRate: number, opts: PitchOptions = {}): PitchTrack {
  const minHz = opts.minHz ?? 60
  const maxHz = opts.maxHz ?? 1200
  const factor = Math.max(1, Math.round(sampleRate / 15000))
  const sr = sampleRate / factor
  const x = highPass(decimate(samples, factor), sr, 45)
  const B = Math.max(8, Math.round((opts.hop ?? 0.005) * sr))
  const K = Math.max(2, Math.round((0.026 * sr) / B))
  const lo = Math.max(2, Math.floor(sr / maxHz))
  const hi = Math.ceil(sr / minHz)
  const frames = Math.max(0, Math.floor((x.length - hi - 2) / B) - K + 1)
  // The middle of the compared stretch for an average voice.
  const offset = (K * B + sr / 200) / 2 / sr
  const track: PitchTrack = { hop: B / sr, offset, f0: new Float32Array(frames), clarity: new Float32Array(frames), level: new Float32Array(frames) }
  if (!frames) return track

  const power = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) power[i + 1] = power[i] + x[i] * x[i]
  const level = track.level!
  const W = K * B
  for (let f = 0; f < frames; f++) {
    const mid = Math.round((offset + f * track.hop) * sr)
    const a = Math.max(0, mid - W / 2) | 0
    const b = Math.min(x.length, a + W)
    level[f] = Math.sqrt((power[b] - power[a]) / Math.max(1, b - a))
  }
  const sorted = Float32Array.from(level).sort()
  const loud = sorted[Math.floor(frames * 0.95)]
  const room = sorted[Math.floor(frames * 0.05)]
  // Quiet enough to be room noise or music leaking from the headphones.
  const gate = Math.max(1e-4, loud * 0.012, Math.min(room * 2.5, loud * 0.05))
  const floor = gate * gate * W * 0.5

  const lagOf = new Float32Array(frames * N)
  const matchOf = new Float32Array(frames * N)
  const peakLag = new Float32Array(hi)
  const peakMatch = new Float32Array(hi)
  const unpitched = new Float32Array(frames)
  const ring = Array.from({ length: K }, () => new Float32Array(hi + 2))
  const sum = new Float64Array(hi + 2)
  const r = new Float32Array(hi + 2)

  const compare = (block: number) => {
    const c = ring[block % K]
    const o = block * B
    for (let tau = lo - 1; tau <= hi + 1; tau++) {
      let s = 0
      const p = o + tau
      for (let j = 0; j < B; j++) s += x[o + j] * x[p + j]
      sum[tau] += s - c[tau]
      c[tau] = s
    }
  }
  for (let b = 0; b < K - 1; b++) compare(b)
  for (let f = 0; f < frames; f++) {
    compare(f + K - 1)
    if (opts.onProgress && f % 512 === 0) opts.onProgress((0.8 * f) / frames)
    if (level[f] < gate) continue
    const o = f * B
    const e0 = power[o + W] - power[o] + floor
    for (let tau = lo - 1; tau <= hi + 1; tau++) r[tau] = (2 * sum[tau]) / (e0 + power[o + tau + W] - power[o + tau] + floor)
    // Every peak is a possible period.
    let peaks = 0
    let top = 0
    for (let tau = lo; tau <= hi; tau++) {
      const v = r[tau]
      if (v < 0.3 || v < r[tau - 1] || v <= r[tau + 1]) continue
      const den = r[tau - 1] - 2 * v + r[tau + 1]
      const d = den < 0 ? (0.5 * (r[tau - 1] - r[tau + 1])) / den : 0
      peakLag[peaks] = tau + d
      peakMatch[peaks] = Math.min(1, v - 0.25 * (r[tau - 1] - r[tau + 1]) * d)
      top = Math.max(top, peakMatch[peaks++])
    }
    // Keep the best few, best first.
    const shorter = SHORTER + BLURRED * (1 - top)
    let have = 0
    for (let p = 0; p < peaks; p++) {
      const match = peakMatch[p] - shorter * Math.log2(peakLag[p] / lo)
      let at = f * N + (have < N ? have : N - 1)
      if (have === N && matchOf[at] >= match) continue
      if (have < N) have++
      for (; at > f * N && matchOf[at - 1] < match; at--) {
        matchOf[at] = matchOf[at - 1]
        lagOf[at] = lagOf[at - 1]
      }
      matchOf[at] = match
      lagOf[at] = peakLag[p]
    }
    // Judge "pitched at all" by the match itself, not by the preference.
    if (have) unpitched[f] = 1 - PITCHED + shorter * Math.log2(lagOf[f * N] / lo)
  }

  const path = smoothestPath(lagOf, matchOf, unpitched)
  const rough = new Float32Array(frames)
  for (let f = 0; f < frames; f++) if (path[f] < N) rough[f] = lagOf[f * N + path[f]] * factor
  tidy(rough, track.hop)
  measure(samples, sampleRate, track, rough, opts.onProgress)
  return track
}

/** Which candidate to believe at each frame (N means unpitched), so that the whole path costs least. */
function smoothestPath(lag: Float32Array, match: Float32Array, unpitched: Float32Array): Uint8Array {
  const frames = unpitched.length
  const S = N + 1
  const back = new Uint8Array(frames * S)
  let cost = new Float64Array(S).fill(0)
  let next = new Float64Array(S)
  const octave = new Float64Array(frames * N)
  for (let i = 0; i < octave.length; i++) octave[i] = lag[i] > 0 ? Math.log2(lag[i]) : 0
  for (let f = 0; f < frames; f++) {
    for (let j = 0; j < S; j++) {
      const mine = f * N + j
      const voiced = j < N
      if (voiced && !lag[mine]) { next[j] = Infinity; continue }
      const local = voiced ? 1 - match[mine] : unpitched[f]
      let best = Infinity
      let from = N
      for (let i = 0; i < S; i++) {
        if (cost[i] === Infinity) continue
        let c = cost[i]
        if (f > 0) {
          if (i < N && voiced) c += LEAP * Math.abs(octave[(f - 1) * N + i] - octave[mine])
          else if (i < N !== voiced) c += SWITCH
        }
        if (c < best) { best = c; from = i }
      }
      next[j] = best + local
      back[f * S + j] = from
    }
    ;[cost, next] = [next, cost]
  }
  const path = new Uint8Array(frames)
  let at = 0
  for (let j = 1; j < S; j++) if (cost[j] < cost[at]) at = j
  for (let f = frames - 1; f >= 0; f--) {
    path[f] = at
    at = back[f * S + at]
  }
  return path
}

/** Close holes of a frame or two inside a note, and drop blips too short to be singing. */
function tidy(lag: Float32Array, hop: number) {
  const n = lag.length
  for (let i = 1; i < n - 1; i++) {
    if (lag[i]) continue
    const end = lag[i + 1] ? i + 1 : i + 2 < n && lag[i + 2] ? i + 2 : 0
    if (!lag[i - 1] || !end || Math.abs(Math.log2(lag[end] / lag[i - 1])) > 0.15) continue
    for (let j = i; j < end; j++) lag[j] = lag[i - 1] + ((lag[end] - lag[i - 1]) * (j - i + 1)) / (end - i + 1)
  }
  const least = Math.ceil(0.03 / hop)
  const usual = Float32Array.from(lag.filter((v) => v > 0)).sort()
  const typical = usual[usual.length >> 1]
  for (let i = 0; i < n;) {
    let j = i
    while (j < n && !!lag[j] === !!lag[i]) j++
    // A whistling s, far from everything sung, is no note either.
    if (lag[i] && (j - i < least || (j - i < 4 * least && Math.abs(Math.log2(lag[(i + j) >> 1] / typical)) > 1.4))) lag.fill(0, i, j)
    i = j
  }
}

/** Measure each period exactly, comparing the two periods either side of the frame's own moment. */
function measure(samples: Float32Array, sampleRate: number, track: PitchTrack, rough: Float32Array, onProgress?: (done: number) => void) {
  const factor = Math.max(1, Math.round(sampleRate / 24000))
  const sr = sampleRate / factor
  const x = decimate(samples, factor)
  const { f0, clarity, hop, offset } = track
  const r = new Float64Array(64)
  for (let f = 0; f < f0.length; f++) {
    if (onProgress && f % 1024 === 0) onProgress(0.8 + (0.2 * f) / f0.length)
    if (!rough[f]) continue
    const guess = rough[f] / factor
    const reach = Math.min(30, Math.max(2, Math.ceil(guess * 0.03)))
    const mid = Math.round(guess)
    const win = Math.round(Math.max(1.6 * guess, 0.009 * sr))
    const centre = (offset + f * hop) * sr
    let best = -1
    for (let d = -reach - 1; d <= reach + 1; d++) {
      const tau = mid + d
      const a = Math.round(centre - (win + tau) / 2)
      if (a < 0 || a + win + tau > x.length) { r[d + reach + 1] = 0; continue }
      let c = 0, e = 1e-12
      for (let j = a, k = a + tau; j < a + win; j++, k++) {
        const u = x[j], v = x[k]
        c += u * v
        e += u * u + v * v
      }
      r[d + reach + 1] = (2 * c) / e
    }
    for (let i = 1; i <= 2 * reach + 1; i++) if (r[i] >= r[i - 1] && r[i] > r[i + 1] && (best < 0 || r[i] > r[best])) best = i
    let lag = guess
    if (best > 0) {
      const den = r[best - 1] - 2 * r[best] + r[best + 1]
      lag = mid + best - reach - 1 + (den < 0 ? (0.5 * (r[best - 1] - r[best + 1])) / den : 0)
      clarity![f] = Math.max(0, r[best])
    } else clarity![f] = Math.max(0, r[reach + 1])
    f0[f] = sr / lag
  }
  // A single frame that disagrees with both neighbours is a slip.
  for (let i = 1; i < f0.length - 1; i++) {
    const a = f0[i - 1], b = f0[i], c = f0[i + 1]
    if (a && b && c && Math.abs(Math.log2(a / c)) < 0.05 && Math.abs(Math.log2((b * b) / (a * c))) > 0.05) f0[i] = Math.sqrt(a * c)
  }
}

/** Pitch (Hz) at any time, sliding between frames; 0 where unvoiced. */
export function pitchAt(track: PitchTrack, time: number): number {
  const { f0 } = track
  const p = (time - track.offset) / track.hop
  const i = Math.floor(p)
  const a = i >= 0 && i < f0.length ? f0[i] : 0
  const b = i + 1 >= 0 && i + 1 < f0.length ? f0[i + 1] : 0
  if (a && b) return a + (b - a) * (p - i)
  return p - i < 0.5 ? a : b
}
