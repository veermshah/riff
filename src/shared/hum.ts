// Hears the notes in a voice: where each one starts and ends and the pitch at
// its centre. A hummed idea becomes a melody this way, and feedback uses the
// same ears to tell how a sung take sits against the song.

import { nearestInScale } from './vocals/tune'
import { detectPitch, hzToMidi } from './vocals/pitch'
import { parseKey, type Scale } from './theory'
import { STEPS_PER_BAR, clamp, midiToPitch, type Note } from './song'
import { stepSeconds } from './project'

export interface HeardNote {
  /** Seconds from the start of the audio. */
  from: number
  to: number
  /** Pitch at the centre of the note, MIDI, with vibrato averaged out and slides left aside. */
  midi: number
  /** Loudness, linear. */
  level: number
  /** The voice was silent (or on a consonant) just before, so the start is a clean one. */
  fresh: boolean
}

const HOP = 0.01
/** What it costs to change note, in frames spent a semitone off. High enough that vibrato stays one note. */
const CHANGE = 4
/** Shorter than this is a slide, a scoop or a catch in the voice. */
const SHORTEST = 0.08

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / (x.length || 1)
const median = (x: number[]) => {
  const s = [...x].sort((a, b) => a - b)
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0
}

/** How far a set of pitches sits from the piano's tuning, -0.5 to 0.5 semitones. */
export function tuningOf(pitches: number[], weights?: number[]): number {
  let [x, y] = [0, 0]
  pitches.forEach((m, i) => {
    const w = weights?.[i] ?? 1
    x += w * Math.cos(2 * Math.PI * m)
    y += w * Math.sin(2 * Math.PI * m)
  })
  return Math.atan2(y, x) / (2 * Math.PI)
}

interface Run { from: number; to: number; midi: number }

/** Split one unbroken stretch of voice into notes: the cheapest path through the semitones. */
function pathOf(pitch: Float32Array, a: number, b: number, tuning: number): Run[] {
  let [lo, hi] = [Infinity, -Infinity]
  for (let i = a; i < b; i++) {
    lo = Math.min(lo, pitch[i])
    hi = Math.max(hi, pitch[i])
  }
  const base = Math.floor(lo - tuning) - 1
  const states = Math.ceil(hi - tuning) + 2 - base
  const cost = new Float32Array(states)
  const back = new Int16Array(states * (b - a))
  for (let i = a; i < b; i++) {
    let cheapest = 0
    for (let s = 1; s < states; s++) if (cost[s] < cost[cheapest]) cheapest = s
    const change = cost[cheapest] + CHANGE
    for (let s = 0; s < states; s++) {
      const stay = cost[s] <= change
      back[(i - a) * states + s] = stay ? s : cheapest
      const d = pitch[i] - tuning - (base + s)
      cost[s] = (stay ? cost[s] : change) + Math.min(2.25, d * d)
    }
  }
  let s = cost.indexOf(Math.min(...cost))
  const runs: Run[] = []
  let end = b
  for (let i = b - 1; i >= a; i--) {
    const prev = back[(i - a) * states + s]
    if (prev !== s || i === a) {
      runs.unshift({ from: i, to: end, midi: base + s })
      end = i
    }
    s = prev
  }
  return runs
}

/** Drop glides and scoops, giving their time to the notes they lead between. */
function withoutGlides(runs: Run[], pitch: Float32Array): Run[] {
  let out = runs.map((r) => ({ ...r }))
  for (;;) {
    const i = out.findIndex((r, i) => {
      if (out.length === 1) return false
      const n = r.to - r.from
      if (n * HOP < SHORTEST) return true
      const [before, after] = [out[i - 1], out[i + 1]]
      if (n * HOP > 0.22 || !before || !after || Math.sign(r.midi - before.midi) !== Math.sign(after.midi - r.midi)) return false
      // A real note in a run settles for a moment; a glide keeps moving through it.
      const [p, q] = [r.from + Math.floor(n * 0.2), r.to - 1 - Math.floor(n * 0.2)]
      return Math.abs(pitch[q] - pitch[p]) > 0.45
    })
    if (i < 0) break
    const r = out[i]
    const [before, after] = [out[i - 1], out[i + 1]]
    const mid = !before ? r.from : !after ? r.to : Math.round((r.from + r.to) / 2)
    if (before) before.to = mid
    if (after) after.from = mid
    out.splice(i, 1)
    out = out.reduce<Run[]>((all, x) => {
      const last = all.at(-1)
      if (last && last.midi === x.midi) last.to = x.to
      else all.push(x)
      return all
    }, [])
  }
  return out
}

/** The notes in a recording of one voice. */
export function heardNotes(samples: Float32Array, sampleRate: number): HeardNote[] {
  const track = detectPitch(samples, sampleRate, { hop: HOP, minHz: 65, maxHz: 1100 })
  const n = track.f0.length
  const pitch = Float32Array.from(track.f0, (hz) => (hz > 0 ? hzToMidi(hz) : NaN))
  const level = new Float32Array(n)
  const half = Math.round(0.01 * sampleRate)
  for (let i = 0; i < n; i++) {
    const at = Math.round((track.offset + i * track.hop) * sampleRate)
    let sum = 0
    for (let j = Math.max(0, at - half); j < Math.min(samples.length, at + half); j++) sum += samples[j] * samples[j]
    level[i] = Math.sqrt(sum / (2 * half))
  }
  // A lost frame or two inside a note is the tracker blinking, not a breath.
  for (let i = 1; i < n; i++) {
    if (!Number.isNaN(pitch[i]) || Number.isNaN(pitch[i - 1])) continue
    let j = i
    while (j < n && j - i < 3 && Number.isNaN(pitch[j])) j++
    if (j < n && !Number.isNaN(pitch[j]) && Math.abs(pitch[j] - pitch[i - 1]) < 1) for (let k = i; k < j; k++) pitch[k] = pitch[i - 1]
  }
  const tuning = tuningOf([...pitch].filter((m) => !Number.isNaN(m)))
  const time = (i: number) => track.offset + (i - 0.5) * track.hop

  const out: HeardNote[] = []
  for (let a = 0; a < n; a++) {
    if (Number.isNaN(pitch[a])) continue
    let b = a
    while (b < n && !Number.isNaN(pitch[b])) b++
    if ((b - a) * HOP >= SHORTEST) {
      const runs = withoutGlides(pathOf(pitch, a, b, tuning), pitch).flatMap((r) => splitAtDips(r, level))
      runs.forEach((r, i) => {
        const skip = Math.floor((r.to - r.from) * 0.2)
        const core = [...pitch.subarray(r.from + skip, r.to - skip)]
        const mid = median(core)
        out.push({
          from: time(r.from), to: time(r.to), midi: mean(core.filter((m) => Math.abs(m - mid) < 1.5)),
          level: Math.max(...level.subarray(r.from, r.to)), fresh: i === 0 || r.from > runs[i - 1].to
        })
      })
    }
    a = b
  }
  return out
}

/** The same pitch hummed twice shows as a dip in loudness between. */
function splitAtDips(r: Run, level: Float32Array): (Run & { dip?: boolean })[] {
  const REACH = Math.round(0.14 / HOP)
  const edge = Math.round(SHORTEST / HOP)
  for (let i = r.from + edge; i < r.to - edge; i++) {
    if (level[i] > level[i - 1] || level[i] > level[i + 1]) continue
    const left = Math.max(...level.subarray(Math.max(r.from, i - REACH), i))
    const right = Math.max(...level.subarray(i + 1, Math.min(r.to, i + 1 + REACH)))
    if (level[i] < Math.min(left, right) * 0.45) return [{ ...r, to: i }, ...splitAtDips({ ...r, from: i }, level)]
  }
  return [r]
}

// ---------------------------------------------------------------------------
// Hum to melody
// ---------------------------------------------------------------------------

export interface MelodyOptions {
  bpm: number
  key: string
  /** Longest melody, in steps. */
  steps: number
  /** Hummed to a click, so time zero is the first beat. */
  onBeat: boolean
}

export interface Melody {
  notes: Note[]
  /** Semitones it was moved to fit the key of the song. */
  moved: number
  /** How far the humming sat from the piano's tuning, cents. */
  cents: number
  /** The hum went on for longer than there was room. */
  cut: boolean
  /** Bars the whole hum takes. */
  bars: number
}

/** Smallest move that puts nearly every note in the key. Humming rarely starts on the song's own note. */
function moveToKey(notes: HeardNote[], tuning: number, scale: Scale): number {
  const fit = (move: number) => {
    let [inside, all] = [0, 0]
    for (const n of notes) {
      const pc = (((Math.round(n.midi - tuning) + move - scale.tonic) % 12) + 12) % 12
      const w = Math.min(1, n.to - n.from)
      all += w
      if (scale.steps.includes(pc)) inside += w
    }
    return all ? inside / all : 1
  }
  const here = fit(0)
  if (here >= 0.85) return 0
  let best = { move: 0, fit: here + 0.12 }
  for (const move of [-1, 1, -2, 2, -3, 3, -4, 4, -5, 5, 6]) {
    const f = fit(move)
    if (f > best.fit + 0.02) best = { move, fit: f }
  }
  return best.move
}

/** Where the 16th grid falls under a hum that had no click, as a share of a step. */
function phaseOf(starts: number[]): number {
  const fresh = starts.length ? starts : [0]
  const [x, y] = [mean(fresh.map((s) => Math.cos(2 * Math.PI * s))), mean(fresh.map((s) => Math.sin(2 * Math.PI * s)))]
  return Math.hypot(x, y) < 0.15 ? fresh[0] % 1 : Math.atan2(y, x) / (2 * Math.PI)
}

/** Fit heard notes to the key and the 16th grid of a song. */
export function melodyOf(heard: HeardNote[], o: MelodyOptions): Melody {
  const empty: Melody = { notes: [], moved: 0, cents: 0, cut: false, bars: 0 }
  const loudest = Math.max(0, ...heard.map((n) => n.level))
  const sung = heard.filter((n) => n.level > loudest * 0.08)
  if (!sung.length) return empty
  const step = stepSeconds(o.bpm)
  const scale = parseKey(o.key)
  const tuning = tuningOf(sung.map((n) => n.midi), sung.map((n) => n.to - n.from))
  const moved = moveToKey(sung, tuning, scale)

  const starts = sung.map((n) => n.from / step)
  const phase = o.onBeat ? 0 : phaseOf(starts)
  const origin = o.onBeat ? 0 : Math.round(starts[0] - phase)
  const placed: { start: number; end: number; midi: number; level: number; len: number }[] = []
  for (const n of sung) {
    let start = Math.max(0, Math.round(n.from / step - phase) - origin)
    const len = (n.to - n.from) / step
    const midi = nearestInScale(n.midi - tuning + moved, scale)
    const last = placed.at(-1)
    if (last && start <= last.start) {
      // Two notes want the same place. Very short ones give way, others move along.
      if (len < 0.5) continue
      if (last.len < 0.5) placed.pop()
      else start = last.start + 1
    }
    placed.push({ start, end: start + len, midi, level: n.level, len })
  }
  const notes: Note[] = placed.map((n, i) => {
    const next = placed[i + 1]?.start ?? Infinity
    let end = Math.max(n.start + 1, Math.round(n.end))
    // A breath shorter than a step is phrasing, not a rest.
    if (next - end <= 1 && next - n.end < 1.2) end = next
    return { pitch: midiToPitch(clamp(n.midi, 24, 108)), start: n.start, length: Math.min(end, next) - n.start, velocity: Math.round(clamp(0.45 + 0.5 * (n.level / loudest), 0.3, 0.95) * 100) / 100 }
  })
  const end = Math.max(...notes.map((n) => n.start + n.length))
  const kept = notes.filter((n) => n.start < o.steps).map((n) => ({ ...n, length: Math.min(n.length, o.steps - n.start) }))
  return { notes: kept, moved, cents: Math.round(tuning * 100), cut: kept.length < notes.length, bars: Math.ceil(end / STEPS_PER_BAR) }
}

export const humToMelody = (samples: Float32Array, sampleRate: number, o: MelodyOptions) => melodyOf(heardNotes(samples, sampleRate), o)
