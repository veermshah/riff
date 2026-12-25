// From a pitch curve to the notes someone sang.
//
// First the vibrato is taken off: its turning points swing evenly around a
// middle line, and that line is the pitch you hear. Then the middle line is cut
// into notes, each a stretch that stays near one pitch, with slides, scoops
// and wandering belonging to the note they lead to.

import { hzToMidi, type PitchTrack } from './pitch'

export interface VoiceNote {
  /** Seconds into the take. */
  from: number
  to: number
  /** The pitch it is heard at (MIDI, with a fraction). */
  pitch: number
  /** Hz, and cents either side; absent when sung straight. */
  vibrato?: { rate: number; depth: number }
  /** How much it wanders, cents. */
  drift: number
}

/** Everything measured about a take. It doesn't depend on any setting, so it is kept. */
export interface Singing {
  track: PitchTrack
  /** Pitch per frame (MIDI) without the vibrato; NaN where unvoiced. */
  middle: Float32Array
  notes: VoiceNote[]
}

export const frameAt = (t: PitchTrack, time: number) => Math.round((time - t.offset) / t.hop)
export const timeOf = (t: PitchTrack, frame: number) => t.offset + frame * t.hop

export function findNotes(track: PitchTrack): Singing {
  const { f0, hop } = track
  const pitch = Float32Array.from(f0, (hz) => (hz ? hzToMidi(hz) : NaN))
  const middle = new Float32Array(pitch)
  const spans: [number, number][] = []
  for (const [a, b] of runs(f0)) {
    takeOffVibrato(pitch, middle, a, b, hop)
    const cuts = settle(middle, [a, ...steps(middle, a, b), b], hop)
    for (let i = 1; i < cuts.length; i++) spans.push(...dips(track, cuts[i - 1], cuts[i]))
  }
  // A consonant too short to stop the note, or a moment of creak, doesn't end it.
  const whole: [number, number][] = []
  for (const s of spans) {
    const p = whole.at(-1)
    if (p && s[0] > p[1] && (s[0] - p[1]) * hop < 0.04 && Math.abs(median(middle, ...p) - median(middle, ...s)) < 0.4 && !quieter(track, p[1], s[0])) p[1] = s[1]
    else whole.push([...s])
  }
  const singing: Singing = { track, middle, notes: [] }
  singing.notes = whole.map(([a, b]) => measureNote(singing, timeOf(track, a - 0.5), timeOf(track, b - 0.5)))
  return singing
}

/** Voiced stretches, end exclusive. */
export function runs(f0: Float32Array): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i < f0.length; i++) {
    if (!f0[i]) continue
    const from = i
    while (i < f0.length && f0[i]) i++
    out.push([from, i])
  }
  return out
}

/** The pitch, vibrato and drift of a stretch of singing. */
export function measureNote({ track, middle }: Pick<Singing, 'track' | 'middle'>, from: number, to: number): VoiceNote {
  const a = Math.max(0, Math.ceil((from - track.offset) / track.hop - 1e-6))
  const b = Math.min(middle.length, Math.ceil((to - track.offset) / track.hop - 1e-6))
  // Leave out the scoop in and the fall at the end where the note is long enough to have a body.
  const trim = Math.min(Math.round(0.07 / track.hop), Math.floor((b - a) / 4))
  const mid = median(middle, a + trim, b - trim)
  let sum = 0, square = 0, n = 0
  for (let i = a + trim; i < b - trim; i++) {
    const d = middle[i] - mid
    if (!(Math.abs(d) < 0.4)) continue
    const w = 0.2 + Math.min(1, (track.level?.[i] ?? 1) * 20)
    sum += w * d
    square += w * d * d
    n += w
  }
  const mean = n ? sum / n : 0
  const note: VoiceNote = { from, to, pitch: Number.isNaN(mid) ? 0 : mid + mean, drift: n ? 100 * Math.sqrt(Math.max(0, square / n - mean * mean)) : 0 }
  // Where the voice crosses its middle line gives the speed, how far it swings the depth.
  let crossings = 0, first = 0, last = 0, swing = 0, count = 0
  let side = 0
  for (let i = a; i < b; i++) {
    const q = track.f0[i] ? hzToMidi(track.f0[i]) - middle[i] : 0
    if (Math.abs(q) < 0.04) continue
    swing += q * q
    count++
    if (side && Math.sign(q) !== side) {
      if (!crossings++) first = i
      last = i
    }
    side = Math.sign(q)
  }
  if (crossings > 3 && count) note.vibrato = { rate: (crossings - 1) / (2 * (last - first) * track.hop), depth: 100 * Math.sqrt((2 * swing) / count) }
  return note
}

function median(x: Float32Array, a: number, b: number): number {
  const v = Array.from(x.subarray(Math.max(0, a), Math.max(0, b))).filter((y) => !Number.isNaN(y)).sort((p, q) => p - q)
  return v.length ? (v[v.length >> 1] + v[(v.length - 1) >> 1]) / 2 : NaN
}

/** Half a turn of vibrato, seconds: 3.6 to 9 turns a second. */
const HALF: [number, number] = [0.055, 0.14]

/** Find stretches of vibrato in one voiced run and replace them with the line they swing around. */
function takeOffVibrato(pitch: Float32Array, middle: Float32Array, a: number, b: number, hop: number) {
  // Slightly smoothed, so that jitter doesn't make turning points.
  const y = new Float64Array(b - a)
  const R = Math.max(1, Math.round(0.012 / hop))
  for (let i = 0; i < y.length; i++) {
    let s = 0, w = 0
    for (let j = Math.max(0, i - R); j <= Math.min(y.length - 1, i + R); j++) {
      const k = 1 - Math.abs(i - j) / (R + 1)
      s += k * pitch[a + j]
      w += k
    }
    y[i] = s / w
  }
  // Turning points at least 8 cents apart in pitch.
  const turns: { at: number; v: number }[] = []
  let top = 0, low = 0, rising = 0
  for (let i = 1; i < y.length; i++) {
    if (y[i] > y[top]) top = i
    if (y[i] < y[low]) low = i
    if (rising >= 0 && y[top] - y[i] > 0.08) {
      if (rising || top > 0) turns.push({ at: top, v: y[top] })
      rising = -1
      low = i
    } else if (rising <= 0 && y[i] - y[low] > 0.08) {
      if (rising || low > 0) turns.push({ at: low, v: y[low] })
      rising = 1
      top = i
    }
  }
  // Vibrato is a chain of turning points at an even pace and of an even size.
  const even = (p: number, q: number, by: number) => p < q * by && q < p * by
  for (let i = 0; i + 1 < turns.length;) {
    const gap = (k: number) => (turns[k + 1].at - turns[k].at) * hop
    const size = (k: number) => Math.abs(turns[k + 1].v - turns[k].v)
    const fits = (k: number) => gap(k) >= HALF[0] && gap(k) <= HALF[1] && size(k) < 4
    let j = i
    while (j + 1 < turns.length && fits(j) && (j === i || (even(gap(j), gap(j - 1), 1.7) && even(size(j), size(j - 1), 2.4)))) j++
    if (j - i >= 3) removeSwing(middle, pitch, turns.slice(i, j + 1), a, b, y)
    i = Math.max(j, i + 1)
  }
}

function removeSwing(middle: Float32Array, pitch: Float32Array, turns: { at: number; v: number }[], a: number, b: number, y: Float64Array) {
  const n = turns.length
  // The middle line, at the points halfway between turns and at the turns themselves.
  const line: { at: number; v: number }[] = []
  for (let k = 0; k < n; k++) {
    if (k > 0 && k < n - 1) line.push({ at: turns[k].at, v: (turns[k - 1].v + 2 * turns[k].v + turns[k + 1].v) / 4 })
    if (k < n - 1 && (k === 0 || k === n - 2)) line.push({ at: (turns[k].at + turns[k + 1].at) / 2, v: (turns[k].v + turns[k + 1].v) / 2 })
  }
  line.sort((p, q) => p.at - q.at)
  // The first and last swings lead in and out: from where the voice last crossed the line.
  const reach = (from: number, dir: number, level: number) => {
    const limit = Math.round((turns[1].at - turns[0].at) * 0.9)
    const sign = Math.sign(y[from] - level)
    let i = from
    while (i + dir >= 0 && i + dir < b - a && Math.abs(i - from) < limit && Math.sign(y[i + dir] - level) === sign) i += dir
    return i
  }
  const start = reach(turns[0].at, -1, line[0].v)
  const end = reach(turns[n - 1].at, 1, line[line.length - 1].v)
  let k = 0
  for (let i = start; i <= end; i++) {
    while (k < line.length - 2 && i > line[k + 1].at) k++
    const p = line[k], q = line[k + 1]
    const u = Math.min(1, Math.max(0, (i - p.at) / (q.at - p.at)))
    middle[a + i] = p.v + (q.v - p.v) * u
  }
  // Ease in where the edge doesn't meet the line, so there is no corner to mistake for a step.
  for (const [edge, dir] of [[start, -1], [end, 1]] as const) {
    const gap = middle[a + edge] - pitch[a + edge]
    for (let m = 1; m <= 6; m++) {
      const i = a + edge + dir * m
      if (i < a || i >= b) break
      if (middle[i] === pitch[i]) middle[i] += gap * (1 - m / 7)
    }
  }
}

/** Grid of pitches a note can sit on while looking for steps, semitones. */
const GRID = 0.2
/** What a new note has to save, in frames times semitones at 5 ms a frame. */
const NEW_NOTE = 11

/** Where one voiced run moves on to another note. */
function steps(middle: Float32Array, a: number, b: number): number[] {
  let lo = Infinity, hi = -Infinity
  for (let i = a; i < b; i++) { lo = Math.min(lo, middle[i]); hi = Math.max(hi, middle[i]) }
  const S = Math.ceil((hi - lo) / GRID) + 1
  if (S < 4) return []
  const n = b - a
  const back = new Int16Array(n * S)
  let cost = new Float64Array(S)
  let next = new Float64Array(S)
  const pre = new Float64Array(S)
  const post = new Float64Array(S)
  const preAt = new Int16Array(S)
  const postAt = new Int16Array(S)
  // A change of less than most of a semitone is wandering, not a note.
  const near = Math.round(0.8 / GRID)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < S; j++) {
      const better = j && pre[j - 1] <= cost[j]
      pre[j] = better ? pre[j - 1] : cost[j]
      preAt[j] = better ? preAt[j - 1] : j
    }
    for (let j = S - 1; j >= 0; j--) {
      const better = j < S - 1 && post[j + 1] <= cost[j]
      post[j] = better ? post[j + 1] : cost[j]
      postAt[j] = better ? postAt[j + 1] : j
    }
    for (let j = 0; j < S; j++) {
      const off = Math.abs(middle[a + i] - lo - j * GRID)
      let best = cost[j], from = j
      if (i) {
        const take = (c: number, k: number) => { if (c < best) { best = c; from = k } }
        if (j >= near) take(pre[j - near] + NEW_NOTE, preAt[j - near])
        if (j + near < S) take(post[j + near] + NEW_NOTE, postAt[j + near])
        for (let d = 2; d < near; d++) {
          const c = NEW_NOTE * (1 + 4 * (1 - d / near))
          if (j >= d) take(cost[j - d] + c, j - d)
          if (j + d < S) take(cost[j + d] + c, j + d)
        }
      }
      next[j] = best + Math.min(1.5, Math.max(0, off - 0.1))
      back[i * S + j] = from
    }
    ;[cost, next] = [next, cost]
  }
  let at = 0
  for (let j = 1; j < S; j++) if (cost[j] < cost[at]) at = j
  const cuts: number[] = []
  for (let i = n - 1; i > 0; i--) {
    const from = back[i * S + at]
    if (from !== at) cuts.push(a + i)
    at = from
  }
  return cuts.reverse()
}

/** A quick slide on the way to a note, or away from one, is part of that note: only what comes to rest is a note itself. */
function settle(middle: Float32Array, cuts: number[], hop: number): number[] {
  const out = [...cuts]
  const rests = (a: number, b: number) => {
    let best = 0
    for (let i = a, from = a, lo = Infinity, hi = -Infinity; i < b; i++) {
      lo = Math.min(lo, middle[i])
      hi = Math.max(hi, middle[i])
      while (hi - lo > 0.6) {
        from++
        lo = Infinity
        hi = -Infinity
        for (let j = from; j <= i; j++) { lo = Math.min(lo, middle[j]); hi = Math.max(hi, middle[j]) }
      }
      best = Math.max(best, i - from + 1)
    }
    return best * hop
  }
  for (;;) {
    // The most restless short piece goes first.
    let worst = -1, least = 0
    for (let i = 1; i < out.length && out.length > 2; i++) {
      if ((out[i] - out[i - 1]) * hop > 0.16) continue
      // How much longer it would have to rest; the first and last have only one neighbour to slide to.
      const r = rests(out[i - 1], out[i]) - (i === 1 || i === out.length - 1 ? 0.09 : 0.06)
      if (r < least) { least = r; worst = i }
    }
    if (worst < 0) return out
    const mid = (i: number) => (i < 1 || i >= out.length ? NaN : median(middle, out[i - 1], out[i]))
    const m = mid(worst), before = Math.abs(mid(worst - 1) - m), after = Math.abs(mid(worst + 1) - m)
    // Singers slide into notes more than out of them.
    out.splice(worst === 1 ? 1 : worst === out.length - 1 ? worst - 1 : before < after * 0.7 ? worst - 1 : worst, 1)
  }
}

const db = (v: number) => 20 * Math.log10(v + 1e-6)

const quieter = (t: PitchTrack, a: number, b: number) => {
  if (!t.level || a < 3) return false
  let low = Infinity
  for (let i = a; i < b; i++) low = Math.min(low, t.level[i])
  return db(low) < Math.min(db(t.level[a - 3]), db(t.level[Math.min(t.level.length - 1, b + 2)])) - 9
}

/** The same pitch sung twice shows as a dip in loudness between the two. */
function dips(t: PitchTrack, a: number, b: number): [number, number][] {
  const least = Math.round(0.1 / t.hop)
  if (!t.level || b - a < 2 * least) return [[a, b]]
  let best = -1, depth = 7
  let left = -Infinity
  const right = new Float32Array(b - a + 1).fill(-Infinity)
  for (let i = b - 1; i >= a; i--) right[i - a] = Math.max(right[i - a + 1], db(t.level[i]))
  for (let i = a; i < b; i++) {
    const v = db(t.level[i])
    left = Math.max(left, v)
    const d = Math.min(left, right[i - a]) - v
    if (d > depth && i - a >= least && b - i >= least) { depth = d; best = i }
  }
  return best < 0 ? [[a, b]] : [...dips(t, a, best), ...dips(t, best, b)]
}
