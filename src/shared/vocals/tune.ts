// Pitch correction for a recorded take.
//
// 1. Find the notes that were sung (pitch.ts, notes.ts).
// 2. Decide what each note should have been: the pitch the singer gave it by
//    hand, the written melody, or the nearest note of the key.
// 3. Move each note as a whole, so its vibrato, its scoop and its small
//    movements come along; then calm the slow wandering as far as asked.
// 4. Lay the sound out again at the new pitch (shift.ts).

import { fullTune, pitchToMidi, type FullTune, type Note, type Song, type TuneSettings } from '../song'
import type { GuideNote } from '../project'
import { parseKey, type Scale } from '../theory'
import { editedNotes, type EditedNote, type TakeEdits } from './edits'
import { findNotes, frameAt, type Singing } from './notes'
import { detectPitch, hzToMidi } from './pitch'
import { findPulses, layOut, type Pulses } from './shift'

export interface TuneContext {
  sampleRate: number
  key: string
  /** The melody lined up with the take, if there is one (used when followMelody is on). */
  guide: GuideNote[]
  /** Seconds a singer may come in ahead of a note and still mean it. */
  early: number
}

const MELODY_NAMES = /^(vocals?|vox|voice|lead vocal)$/i
export const isMelodyPart = (t: { name: string }) => MELODY_NAMES.test(t.name.trim())

/** The melody to follow: a track named "Vocal" (or "Vox"/"Voice"), if the song has one. */
export function vocalMelody(song: Song): Note[] {
  const t = song.tracks.find(isMelodyPart)
  return t ? t.notes.filter((n) => pitchToMidi(n.pitch) !== null) : []
}

export const TUNE_PRESETS = {
  natural: { strength: 1, speed: 0.12, humanize: 0.5, vibrato: 1 },
  pop: { strength: 1, speed: 0.045, humanize: 0.2, vibrato: 0.9 },
  tight: { strength: 1, speed: 0.015, humanize: 0, vibrato: 0.5 },
  hard: { strength: 1, speed: 0, humanize: 0, vibrato: 0 }
} satisfies Record<string, Partial<TuneSettings>>
export type TunePreset = keyof typeof TUNE_PRESETS

/** The preset these settings are, if any. */
export function presetOf(tune: TuneSettings): TunePreset | null {
  const t = fullTune(tune)
  const same = (p: TunePreset) => Object.entries(TUNE_PRESETS[p]).every(([k, v]) => Math.abs(t[k as 'speed'] - v) < 1e-6)
  return (Object.keys(TUNE_PRESETS) as TunePreset[]).find(same) ?? null
}

/** Nearest note of the scale to a (fractional) MIDI pitch. */
export function nearestInScale(m: number, scale: Pick<Scale, 'tonic' | 'steps'>): number {
  const base = Math.floor(m) - 12
  let best = Math.round(m)
  let bestDist = Infinity
  for (let n = base; n <= base + 24; n++) {
    const pc = (((n - scale.tonic) % 12) + 12) % 12
    if (!scale.steps.includes(pc)) continue
    const dist = Math.abs(n - m)
    if (dist < bestDist) { bestDist = dist; best = n }
  }
  return best
}

/** The notes a take is pulled to when no melody says otherwise. */
export const scaleOf = (ctx: Pick<TuneContext, 'key'>, tune: Pick<TuneSettings, 'notes'>): Pick<Scale, 'tonic' | 'steps'> =>
  tune.notes?.length ? { tonic: 0, steps: tune.notes } : parseKey(ctx.key)

// ---------------------------------------------------------------------------
// Measuring a take. Slow, and the same whatever the settings, so it is kept.
// ---------------------------------------------------------------------------

/** Goes up when the measuring changes, so kept results are made again. */
export const ANALYSIS_VERSION = 1

export interface Analysis {
  version: number
  length: number
  singing: Singing
  pulses: Pulses
}

export function analyse(x: Float32Array, sampleRate: number, onProgress?: (done: number) => void): Analysis {
  const track = detectPitch(x, sampleRate, { onProgress: onProgress && ((d) => onProgress(d * 0.8)) })
  const singing = findNotes(track)
  const pulses = findPulses(x, sampleRate, track)
  onProgress?.(1)
  return { version: ANALYSIS_VERSION, length: x.length, singing, pulses }
}

// ---------------------------------------------------------------------------
// What each note should be
// ---------------------------------------------------------------------------

export interface TunedNote extends EditedNote {
  /** The pitch it is pulled to (MIDI). */
  target: number
  /** Where the target came from. */
  by: 'hand' | 'melody' | 'scale'
  /** 0..1, how far. */
  amount: number
  /** 0..2 */
  keepVibrato: number
}

export function tuneNotes(singing: Singing, ctx: TuneContext, tune: TuneSettings, edits?: TakeEdits): TunedNote[] {
  const full = fullTune(tune)
  const scale = scaleOf(ctx, tune)
  const guide = tune.followMelody ? ctx.guide : []
  const notes = editedNotes(singing, edits)
  const lean = usualError(notes, scale)
  return notes.map((n) => {
    const melody = guide.length ? fromMelody(n, guide, ctx.early) : null
    const target = n.edit?.pitch ?? melody ?? nearestInScale(n.pitch - lean, scale)
    return {
      ...n, target, by: n.edit?.pitch !== undefined ? 'hand' : melody !== null ? 'melody' : 'scale',
      // Off for the take still leaves notes moved by hand where the singer put them.
      amount: n.edit?.asSung ? 0 : (n.edit?.amount ?? (tune.on || n.edit?.pitch === undefined ? full.strength : 1)),
      keepVibrato: n.edit?.asSung ? 1 : (n.edit?.vibrato ?? full.vibrato)
    }
  })
}

/** The melody note someone was singing, in their own octave, or null when they were clearly doing something else. */
function fromMelody(n: EditedNote, guide: GuideNote[], early: number): number | null {
  let best: number | null = null
  let most = 0
  const length = n.to - n.from
  for (const g of guide) {
    if (g.from - early > n.to) break
    const shared = Math.min(n.to, g.to + 0.05) - Math.max(n.from, g.from - Math.min(early, length / 2))
    if (shared <= 0) continue
    const target = g.midi + 12 * Math.round((n.pitch - g.midi) / 12)
    const off = Math.abs(target - n.pitch)
    const share = Math.min(1, shared / length)
    // Close by is meant. Further off it has to be most of both notes, or it's a run or an ornament.
    if (off > 3.5 || share < 0.25 || (off > 1.2 && (share < 0.5 || shared < 0.4 * (g.to - g.from)))) continue
    const score = share - off * 0.25
    if (best === null || score > most) { best = target; most = score }
  }
  return best
}

/** People who sing flat (or sharp) do so all the way through. Knowing by how much helps to tell which note was meant. */
function usualError(notes: EditedNote[], scale: Pick<Scale, 'tonic' | 'steps'>): number {
  let x = 0, y = 0, all = 0
  for (const n of notes) {
    const a = 2 * Math.PI * (n.pitch - Math.round(n.pitch))
    const w = Math.min(1, n.to - n.from)
    x += w * Math.cos(a)
    y += w * Math.sin(a)
    all += w
  }
  if (all < 3 || Math.hypot(x, y) / all < 0.75) return 0
  const lean = Math.atan2(y, x) / (2 * Math.PI)
  // Only trust it when it brings the notes closer to the scale.
  const miss = (by: number) => notes.reduce((s, n) => s + Math.min(1, n.to - n.from) * Math.abs(nearestInScale(n.pitch - by, scale) - n.pitch + by), 0)
  return miss(lean) < miss(0) * 0.7 ? lean : 0
}

// ---------------------------------------------------------------------------
// How the pitch gets there
// ---------------------------------------------------------------------------

/** Off by less than this many semitones is in tune already, and in-tune singing is not touched. */
const IN_TUNE = 0.03
/** Movement inside a note smaller than this is the voice being alive. */
const ALIVE = 0.08

const soften = (v: number, by: number) => Math.sign(v) * Math.max(0, Math.abs(v) - by)
const leave = (v: number, by: number) => (Math.abs(v) <= by ? 0 : v * Math.min(1, (Math.abs(v) - by) / (by * 0.6)))

/** Semitones to add at every frame of the pitch track. */
export function shiftCurve({ track, middle }: Singing, notes: TunedNote[], tune: TuneSettings, scale: Pick<Scale, 'tonic' | 'steps'>): Float32Array {
  const full = fullTune(tune)
  const { f0, hop } = track
  const out = new Float32Array(f0.length)
  const hard = full.speed < 0.012
  /** The whole-note part, which has to pass from one note to the next. */
  const whole = new Float32Array(f0.length)
  const spans = notes.map((n) => [Math.max(0, frameAt(track, n.from + hop / 2)), Math.min(f0.length, frameAt(track, n.to + hop / 2))])
  notes.forEach((n, k) => {
    const [a, b] = spans[k]
    const off = n.target - n.pitch
    const move = n.by === 'hand' || hard ? off : leave(off, IN_TUNE)
    // Calm: how much of the movement inside the note goes, and how quickly it is caught.
    const calm = n.edit?.asSung ? 0 : n.amount * (1 - 0.85 * full.humanize)
    const catchUp = full.speed <= 0 ? 1 : 1 - Math.exp(-hop / full.speed)
    const steps = hard && !n.edit ? stairs(middle, a, b, n, scale, hop) : null
    let pull = 0
    for (let i = a; i < b; i++) {
      whole[i] = move * n.amount
      if (Number.isNaN(middle[i])) { pull = 0; continue }
      const swing = hzToMidi(f0[i]) - middle[i]
      const away = middle[i] - n.pitch
      const wish = -calm * (hard ? away : soften(away, ALIVE * Math.min(1, full.humanize * 2)))
      pull += (wish - pull) * catchUp
      // Never past the note: a scoop that has arrived must not be pushed on above it.
      pull = wish > 0 ? Math.min(Math.max(pull, 0), wish) : Math.max(Math.min(pull, 0), wish)
      out[i] = pull + (n.keepVibrato - 1) * swing + (steps ? (steps[i - a] - n.target) * n.amount : 0)
    }
  })
  blend(whole, spans, full, hop)
  for (let i = 0; i < out.length; i++) out[i] += whole[i]
  return out
}

/** The hard-tuned sound: a slide between far-off notes climbs the scale like stairs. */
function stairs(middle: Float32Array, a: number, b: number, n: TunedNote, scale: Pick<Scale, 'tonic' | 'steps'>, hop: number): Float32Array {
  const out = new Float32Array(b - a).fill(n.target)
  const least = Math.round(0.035 / hop)
  const at = (i: number) => (Math.abs(middle[i] - n.pitch) > 0.9 ? nearestInScale(middle[i], scale) : n.target)
  for (let i = a; i < b;) {
    let j = i
    while (j < b && at(j) === at(i)) j++
    if (j - i >= least) out.fill(at(i), i - a, j - a)
    i = j
  }
  return out
}

/** Slurred notes with different corrections pass from one to the other during the slide between them. */
function blend(whole: Float32Array, spans: number[][], full: FullTune, hop: number) {
  const reach = Math.round(Math.min(0.06, 0.012 + full.speed * 0.4) / hop)
  if (full.speed < 0.012) return
  const before = new Float32Array(whole)
  for (let k = 1; k < spans.length; k++) {
    const [p, q] = [spans[k - 1], spans[k]]
    if (q[0] - p[1] > 1) continue
    const r = Math.min(reach, (p[1] - p[0]) >> 1, (q[1] - q[0]) >> 1)
    const from = before[p[1] - 1], to = before[q[0]]
    for (let i = q[0] - r; i < q[0] + r; i++) {
      const u = (i - q[0] + r + 0.5) / (2 * r)
      whole[i] = from + (to - from) * u * u * (3 - 2 * u)
    }
  }
}

/** Reads a per-frame curve at any time; where a stretch ends, its last value holds. */
export function curveAt(s: Singing, curve: Float32Array): (time: number) => number {
  const { f0, offset, hop } = s.track
  const n = f0.length
  return (time) => {
    const p = (time - offset) / hop
    const i = Math.min(n - 1, Math.max(0, Math.floor(p)))
    const j = Math.min(n - 1, i + 1)
    if (!f0[i] && !f0[j]) return curve[i] || curve[Math.max(0, i - 1)] || curve[Math.min(n - 1, j + 1)] || 0
    if (!f0[i]) return curve[j]
    if (!f0[j]) return curve[i]
    return curve[i] + (curve[j] - curve[i]) * Math.min(1, Math.max(0, p - i))
  }
}

/** Whether these settings leave the recording exactly as it is. */
export const leavesAlone = (tune: TuneSettings, edits?: TakeEdits) => {
  const byHand = edits?.notes?.some((e) => !e.asSung)
  return !byHand && (!tune.on || (tune.strength <= 0 && fullTune(tune).vibrato === 1 && !fullTune(tune).formant))
}

export interface TunePlan {
  notes: TunedNote[]
  /** Semitones to add per frame of the pitch track. */
  curve: Float32Array
  /** The settings that count: with autotune off only the notes changed by hand move. */
  used: TuneSettings
}

/** What will happen to a take, before any sound is made. */
export function planTune(singing: Singing, ctx: TuneContext, tune: TuneSettings, edits?: TakeEdits): TunePlan {
  const used: TuneSettings = tune.on ? tune : { ...tune, strength: 0, vibrato: 1, formant: 0, humanize: 1 }
  const notes = tuneNotes(singing, ctx, used, edits)
  return { notes, curve: shiftCurve(singing, notes, used, scaleOf(ctx, used)), used }
}

/** Autotune a mono take. Returns the corrected audio, exactly as long. */
export function autotune(x: Float32Array, ctx: TuneContext, tune: TuneSettings, edits?: TakeEdits, known?: Analysis, onProgress?: (done: number) => void): Float32Array {
  if (leavesAlone(tune, edits)) return x
  const a = known ?? analyse(x, ctx.sampleRate, onProgress && ((d) => onProgress(d * 0.7)))
  const { curve, used } = planTune(a.singing, ctx, tune, edits)
  return layOut(x, ctx.sampleRate, a.pulses, {
    shift: curveAt(a.singing, curve), formant: fullTune(used).formant, onProgress: onProgress && ((d) => onProgress(known ? d : 0.7 + d * 0.3))
  })
}
