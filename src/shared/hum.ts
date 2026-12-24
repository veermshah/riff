// A hummed idea becomes a melody: the notes of the voice, moved into the
// song's key and onto its 16th grid.

import { findNotes } from './vocals/notes'
import { detectPitch } from './vocals/pitch'
import { nearestInScale } from './vocals/scale'
import { parseKey, type Scale } from './theory'
import { STEPS_PER_BAR, clamp, midiToPitch, type Note } from './song'
import { stepSeconds } from './project'

export interface HeardNote {
  /** Seconds from the start of the audio. */
  from: number
  to: number
  /** Pitch at the centre of the note, MIDI with a fraction. */
  midi: number
  /** Loudness, linear. */
  level: number
}

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / (x.length || 1)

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

/** The notes in a recording of one voice. */
export function heardNotes(samples: Float32Array, sampleRate: number): HeardNote[] {
  return findNotes(detectPitch(samples, sampleRate)).notes.map(({ from, to, pitch }) => {
    let sum = 0
    const [a, b] = [Math.max(0, Math.round(from * sampleRate)), Math.min(samples.length, Math.round(to * sampleRate))]
    for (let i = a; i < b; i++) sum += samples[i] * samples[i]
    return { from, to, midi: pitch, level: Math.sqrt(sum / Math.max(1, b - a)) }
  })
}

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
