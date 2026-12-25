// One loop: the shape a section of a song has while it is being composed,
// played by hand or edited in the piano roll. A whole song is a Project
// (project.ts), which is made of these. Time is measured in 16th-note steps.

import { normalizeFeel, type Feel } from './feel'
import { normalizeMix, type ChannelMix } from './mixer'
import { INSTRUMENT_IDS, isBassRole, isDrumKit, isInstrument, type InstrumentId } from './instruments'

export const STEPS_PER_BAR = 16

/** Every instrument id; see instruments.ts for labels, categories and sounds. */
export const INSTRUMENTS = INSTRUMENT_IDS
export type Instrument = InstrumentId

export const DRUM_SOUNDS = ['kick', 'snare', 'clap', 'hat', 'openhat', 'tom', 'rim', 'crash', 'ride', 'cowbell'] as const
export type DrumSound = (typeof DRUM_SOUNDS)[number]

export interface Note {
  /** Scientific pitch like "C4" / "F#2", or a DrumSound on drum tracks. */
  pitch: string
  /** Start position in 16th steps from the start of the loop. */
  start: number
  /** Length in 16th steps. */
  length: number
  /** 0..1 */
  velocity: number
  /** Struck this many times, evenly, within its length: hi-hat rolls, triplets, tremolo. */
  roll?: number
}

export const MAX_ROLL = 8

export interface Track {
  id: string
  name: string
  instrument: Instrument
  /** 0..1 */
  volume: number
  muted: boolean
  /** Played by hand: Claude must not change it. */
  locked: boolean
  /** Tone, dynamics and effects; absent means the defaults (mixer.ts). */
  mix?: Partial<ChannelMix>
  /** How it is played; absent means straight from the grid (feel.ts). */
  feel?: Partial<Feel>
  notes: Note[]
}

/** Autotune settings for a recorded take. */
export interface TuneSettings {
  on: boolean
  /** 0..1: how far each note is pulled to the target pitch. */
  strength: number
  /** Seconds to glide to the target. 0 = hard, robotic snap; 0.2 = natural. */
  speed: number
  /** Pull to the notes of the Vocal track when there is one, else to the key. */
  followMelody: boolean
  /** 0..1: how much of the voice's own unsteadiness inside a note stays. Takes from older versions leave this and the ones below out. */
  humanize?: number
  /** 0..2: how much of the sung vibrato stays; 1 is as sung. */
  vibrato?: number
  /** Semitones the size of the voice moves: up is smaller and brighter. */
  formant?: number
  /** Notes to pull to (0 is C, 11 is B) when the singer picked their own instead of the key's. */
  notes?: number[]
}

export type FullTune = Required<Omit<TuneSettings, 'notes'>> & Pick<TuneSettings, 'notes'>

/** Fill in what older takes don't say. Their faster settings also flattened the vibrato, so that is kept. */
export const fullTune = (t: TuneSettings): FullTune => ({
  ...t, humanize: t.humanize ?? clamp(t.speed / 0.2, 0, 1), vibrato: t.vibrato ?? clamp((t.speed - 0.01) / 0.04, 0, 1), formant: t.formant ?? 0
})

export function normalizeTune(raw: unknown): TuneSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const some = (key: 'humanize' | 'vibrato' | 'formant', lo: number, hi: number) => (typeof r[key] === 'number' ? { [key]: clamp(num(r[key], 0), lo, hi) } : {})
  const notes = Array.isArray(r.notes) ? [...new Set(r.notes.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < 12))].sort((a, b) => a - b) : []
  // Brand new settings come whole; ones from an older version keep their gaps.
  const base = 'speed' in r || 'strength' in r ? { on: true, strength: DEFAULT_TUNE.strength, speed: DEFAULT_TUNE.speed, followMelody: true } : DEFAULT_TUNE
  return {
    ...base,
    on: r.on !== false,
    strength: clamp(num(r.strength, DEFAULT_TUNE.strength), 0, 1),
    speed: clamp(num(r.speed, DEFAULT_TUNE.speed), 0, 0.5),
    followMelody: r.followMelody !== false,
    ...some('humanize', 0, 1), ...some('vibrato', 0, 2), ...some('formant', -6, 6),
    ...(notes.length ? { notes } : {})
  }
}

export const VOICES = ['aria', 'leo', 'robo'] as const
export type VoiceId = (typeof VOICES)[number]

/**
 * A vocal recording or a generated sung part, placed on the loop. The audio
 * itself is kept separately (it's too big for the song file); this is
 * everything needed to place, mix and re-process it.
 */
export interface VocalTake {
  id: string
  name: string
  kind: 'recorded' | 'generated'
  /** 16th step in the loop where the take starts. */
  start: number
  /** Length in seconds. */
  duration: number
  /** 0..1 */
  volume: number
  muted: boolean
  tune: TuneSettings
  /** Generated takes: which voice sang it. */
  voice?: VoiceId
}

export const DEFAULT_TUNE: TuneSettings = { on: true, strength: 1, speed: 0.12, followMelody: true, humanize: 0.5, vibrato: 1, formant: 0 }

export interface Song {
  title: string
  bpm: number
  key: string
  bars: number
  /** 0..0.5 — delays every other 16th for groove. */
  swing: number
  /** Lyrics text with optional [Section] headers. */
  lyrics: string
  tracks: Track[]
  /** Recorded and generated vocals, played over the loop. */
  vocals: VocalTake[]
}

export function emptySong(): Song {
  return { title: 'Untitled', bpm: 100, key: 'C minor', bars: 2, swing: 0, lyrics: '', tracks: [], vocals: [] }
}

// ---------------------------------------------------------------------------
// Pitch helpers
// ---------------------------------------------------------------------------

const NOTE_INDEX: Record<string, number> = {
  C: 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, F: 5, 'F#': 6, GB: 6,
  G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11
}
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** "C4" -> 60. Returns null for anything that isn't a pitch. */
export function pitchToMidi(pitch: string): number | null {
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(pitch.trim())
  if (!m) return null
  const name = (m[1] + m[2]).toUpperCase()
  const idx = NOTE_INDEX[name]
  if (idx === undefined) return null
  return (parseInt(m[3], 10) + 1) * 12 + idx
}

export function midiToPitch(midi: number): string {
  return `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`
}

// ---------------------------------------------------------------------------
// Validation / normalisation — anything coming from the model or a file goes
// through here so the renderer can trust the shape.
// ---------------------------------------------------------------------------

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
export const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

/** Keep only notes an instrument can play, inside the loop, sorted by start. */
export function cleanNotes(raw: unknown, instrument: Instrument, totalSteps: number): Note[] {
  const drums = isDrumKit(instrument)
  const mono = isBassRole(instrument)
  const notes: Note[] = []
  // The same drum hit or pitch can't fire twice at once, and basses play one note at a time.
  const seen = new Set<string>()
  for (const n of Array.isArray(raw) ? raw : []) {
    const nr = (n ?? {}) as Record<string, unknown>
    // An AI writes a roll into the pitch, as in "hat x3", so that notes without one stay short.
    const [, pitch, times] = /^(.*?)(?:\s*[x×](\d+))?$/i.exec(typeof nr.pitch === 'string' ? nr.pitch.trim() : '') ?? ['', '', '']
    const roll = clamp(Math.round(num(nr.roll, times ? +times : 1)), 1, MAX_ROLL)
    const valid = drums ? (DRUM_SOUNDS as readonly string[]).includes(pitch) : pitchToMidi(pitch) !== null
    if (!valid) continue
    const start = Math.round(num(nr.start, -1))
    if (start < 0 || start >= totalSteps) continue
    const length = clamp(Math.round(num(nr.length, 1)), 1, totalSteps - start)
    const key = mono ? `${start}` : `${pitch}@${start}`
    if (seen.has(key)) continue
    seen.add(key)
    notes.push({ pitch, start, length, velocity: clamp(num(nr.velocity, 0.8), 0.05, 1), ...(roll > 1 ? { roll } : {}) })
  }
  return notes.sort((a, b) => a.start - b.start)
}

/** Notes the way an AI writes them, with a roll as part of the pitch: "hat x3". */
export const spelled = (notes: Note[]): Omit<Note, 'roll'>[] => notes.map(({ roll, ...n }) => (roll ? { ...n, pitch: `${n.pitch} x${roll}` } : n))

let idCounter = 0
export const newId = () => `t${Date.now().toString(36)}${(idCounter++).toString(36)}`

/** An id that stays unique across computers, for things that sync: songs, takes, notes, releases. */
export function uniqueId(prefix = ''): string {
  const b = crypto.getRandomValues(new Uint8Array(12))
  return prefix + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

export function normalizeSong(raw: unknown): Song {
  const r = (raw ?? {}) as Record<string, unknown>
  const bars = clamp(Math.round(num(r.bars, 2)), 1, 16)
  const totalSteps = bars * STEPS_PER_BAR
  const tracksRaw = Array.isArray(r.tracks) ? r.tracks : []

  const tracks: Track[] = tracksRaw.slice(0, 16).map((t) => {
    const tr = (t ?? {}) as Record<string, unknown>
    const instrument: Instrument = isInstrument(tr.instrument) ? tr.instrument : 'keys'
    const notes = cleanNotes(tr.notes, instrument, totalSteps)
    const mix = normalizeMix(tr.mix)
    const feel = normalizeFeel(tr.feel)
    return {
      id: typeof tr.id === 'string' && tr.id ? tr.id : newId(),
      name: typeof tr.name === 'string' && tr.name ? tr.name.slice(0, 40) : instrument,
      instrument,
      volume: clamp(num(tr.volume, 0.8), 0, 1),
      muted: tr.muted === true,
      locked: tr.locked === true,
      ...(mix ? { mix } : {}),
      ...(feel ? { feel } : {}),
      notes
    }
  })

  const vocalsRaw = Array.isArray(r.vocals) ? r.vocals : []
  const vocals: VocalTake[] = vocalsRaw.slice(0, 8).flatMap((v) => {
    const vr = (v ?? {}) as Record<string, unknown>
    if (typeof vr.id !== 'string' || !vr.id) return []
    const voice = (VOICES as readonly string[]).includes(vr.voice as string) ? (vr.voice as VoiceId) : undefined
    return [
      {
        id: vr.id.slice(0, 40),
        name: typeof vr.name === 'string' && vr.name ? vr.name.slice(0, 40) : 'Vocal take',
        kind: vr.kind === 'generated' ? 'generated' : 'recorded',
        start: clamp(Math.round(num(vr.start, 0)), 0, totalSteps - 1),
        duration: clamp(num(vr.duration, 0), 0, 600),
        volume: clamp(num(vr.volume, 0.9), 0, 1),
        muted: vr.muted === true,
        tune: normalizeTune(vr.tune),
        ...(voice ? { voice } : {})
      }
    ]
  })

  return {
    title: typeof r.title === 'string' && r.title ? r.title.slice(0, 80) : 'Untitled',
    bpm: clamp(Math.round(num(r.bpm, 100)), 40, 220),
    key: typeof r.key === 'string' && r.key ? r.key.slice(0, 24) : 'C minor',
    bars,
    swing: clamp(num(r.swing, 0), 0, 0.5),
    lyrics: typeof r.lyrics === 'string' ? r.lyrics.slice(0, 20000) : '',
    tracks,
    vocals
  }
}
