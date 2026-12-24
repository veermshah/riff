// A singing voice from a speaking one.
//
// Kokoro is a small speech model that first plans how long every sound lasts
// and how the pitch moves, and then speaks that plan. Riff changes the plan so
// that the words come out on the pitches of the melody. Their timing stays
// close to speech: asked to hold a sound for long, the model loses track of
// which one it was ("summer" turns into hiss), while at its own pace every
// word is clear, even an octave above a speaking voice. The vowels are made
// longer afterwards, by the same engine that tunes recordings, so that each
// one starts on its note and lasts as long as the note does.

import { biquad, Filter } from '../dsp/biquad'
import { isVowel, type Phoneme, type Vowel } from './phonemes'
import { detectPitch, hzToMidi, midiToHz, pitchAt, type PitchTrack } from './pitch'
import { findPulses, layOut } from './shift'

export const VOICE_RATE = 24000
/** Seconds in one step of the model's plan. Its pitch and loudness have two values per step. */
const STEP = 0.025
/** Sounds come out this much before their step in the plan. */
const AHEAD = 0.03

export interface ScoreNote {
  midi: number
  /** Seconds. */
  from: number
  to: number
}

export interface ScoreSyllable {
  phonemes: Phoneme[]
  /** 1 is where the word is stressed, 2 a little, 0 not. */
  stress: 0 | 1 | 2
  /** A word begins here. */
  begins: boolean
  /** One note, or several for a syllable that is held over them. */
  notes: ScoreNote[]
}

export interface Plan {
  /** Steps per token, as fractions. */
  durations: Float32Array
  /** Hz. */
  f0: Float32Array
  /** Loudness, on the model's own scale. */
  energy: Float32Array
}

/** The two halves of the model. */
export interface Speaker {
  /** Plan a phrase; with `steps`, around those lengths. */
  plan(ids: number[], style: Float32Array, speed: number, steps?: number[]): Promise<Plan>
  speak(ids: number[], style: Float32Array, steps: number[], f0: Float32Array, energy: Float32Array): Promise<Float32Array>
}

export interface SingingVoice {
  /** The model's description of a speaker: 256 numbers for every length of phrase. */
  style: Float32Array
  /** Semitones to move the melody into the voice's range. */
  shift: number
  /** Cents either side. */
  vibrato: number
  /** Straight from note to note, without slides or vibrato. */
  robot?: boolean
}

// ---------------------------------------------------------------------------
// Spelling sounds the way the model learned them
// ---------------------------------------------------------------------------

const SOUND: Record<Phoneme, string> = {
  AA: 'ɑ', AE: 'æ', AH: 'ʌ', AO: 'ɔ', AW: 'W', AY: 'I', EH: 'ɛ', ER: 'ɜɹ', EY: 'A', IH: 'ɪ', IY: 'i', OW: 'O', OY: 'Y', UH: 'ʊ', UW: 'u',
  B: 'b', CH: 'ʧ', D: 'd', DH: 'ð', F: 'f', G: 'ɡ', HH: 'h', JH: 'ʤ', K: 'k', L: 'l', M: 'm', N: 'n', NG: 'ŋ', P: 'p', R: 'ɹ', S: 's', SH: 'ʃ',
  T: 't', TH: 'θ', V: 'v', W: 'w', Y: 'j', Z: 'z', ZH: 'ʒ'
}
/** Where each sound is in the model's alphabet. */
const TOKENS: Record<string, number> = {
  $: 0, '.': 4, ' ': 16, A: 24, I: 25, O: 31, W: 39, Y: 41, b: 44, d: 46, f: 48, h: 50, i: 51, j: 52, k: 53, l: 54, m: 55, n: 56, p: 58, s: 61, t: 62, u: 63, v: 64, w: 65, z: 68,
  'ɑ': 69, 'æ': 72, 'ɔ': 76, 'ð': 81, 'ʤ': 82, 'ə': 83, 'ɛ': 86, 'ɜ': 87, 'ɡ': 92, 'ɪ': 102, 'ŋ': 112, 'θ': 119, 'ɹ': 123, 'ʃ': 131, 'ʧ': 133, 'ʊ': 135, 'ʌ': 138, 'ʒ': 147, 'ˈ': 156, 'ˌ': 157
}

interface Token {
  id: number
  /** Which syllable it belongs to; -1 for the silence around the phrase. */
  syllable: number
  vowel: boolean
}

export function spell(phrase: ScoreSyllable[]): Token[] {
  const tokens: Token[] = [{ id: TOKENS.$, syllable: -1, vowel: false }]
  const put = (chars: string, syllable: number, vowel = false) => { for (const c of chars) tokens.push({ id: TOKENS[c], syllable, vowel }) }
  phrase.forEach((s, k) => {
    if (k && s.begins) put(' ', k - 1)
    const at = Math.max(0, s.phonemes.findIndex(isVowel))
    s.phonemes.forEach((p, i) => {
      if (i !== at) return put(SOUND[p], k)
      const plain = !s.stress && p === 'AH' ? 'ə' : !s.stress && p === 'ER' ? 'əɹ' : SOUND[p]
      put((s.stress === 1 ? 'ˈ' : s.stress === 2 ? 'ˌ' : '') + plain, k, true)
    })
  })
  put('.', -1)
  put('$', -1)
  return tokens
}

// ---------------------------------------------------------------------------
// Phrases and pitch
// ---------------------------------------------------------------------------

/** A rest this long between two words is a new breath. */
const REST = 0.3

/** Cut a line where the melody breathes. */
export function breaths(line: ScoreSyllable[]): ScoreSyllable[][] {
  const out: ScoreSyllable[][] = []
  for (const s of line) {
    const cur = out[out.length - 1]
    const before = cur?.[cur.length - 1].notes.at(-1)
    if (!cur || (s.begins && s.notes[0].from - before!.to >= REST)) out.push([s])
    else cur.push(s)
  }
  return out
}

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))

/** The melody the way a voice moves through it: slides, a scoop into a phrase, vibrato that comes in late, never quite still. */
export function melodyOf(phrase: ScoreSyllable[], voice: Pick<SingingVoice, 'shift' | 'vibrato' | 'robot'>): { plain: (t: number) => number; sung: (t: number) => number } {
  const notes = phrase.flatMap((s) => s.notes)
  const at = (t: number) => {
    let k = 0
    while (k + 1 < notes.length && t >= notes[k + 1].from - (voice.robot ? 0 : 0.04)) k++
    return k
  }
  const plain = (t: number) => {
    const k = at(t)
    const n = notes[k], p = notes[k - 1]
    return voice.shift + (p && !voice.robot ? p.midi + (n.midi - p.midi) * ease((t - n.from + 0.04) / 0.07) : n.midi)
  }
  return {
    plain,
    sung: (t) => {
      if (voice.robot) return plain(t)
      const k = at(t)
      const n = notes[k]
      const held = t - n.from
      const scoop = k ? 0 : -0.6 * (1 - ease((held + 0.03) / 0.1))
      const swing = n.to - n.from > 0.45 ? (voice.vibrato / 100) * ease((held - 0.25) / 0.35) * Math.sin(2 * Math.PI * 5.4 * (held - 0.25)) : 0
      return plain(t) + scoop + swing + 0.04 * Math.sin(5.1 * t + 1) * Math.sin(1.7 * t)
    }
  }
}

// ---------------------------------------------------------------------------
// Singing a phrase
// ---------------------------------------------------------------------------

/** Longest the model is asked to draw a vowel out, compared to speech. */
const DRAWL = 1.3

/** Steps for every token: speech, a little drawn out on long notes and hurried on short ones. */
function pace(phrase: ScoreSyllable[], tokens: Token[], natural: Float32Array): number[] {
  const length = Array.from(natural, (d) => Math.max(1, d))
  phrase.forEach((s, k) => {
    // From this vowel to the next, or to the end of the phrase.
    const a = tokens.findIndex((t) => t.syllable === k && t.vowel)
    const b = k + 1 < phrase.length ? tokens.findIndex((t) => t.syllable === k + 1 && t.vowel) : tokens.length - 2
    const room = ((k + 1 < phrase.length ? phrase[k + 1].notes[0].from : s.notes[s.notes.length - 1].to + 0.05) - s.notes[0].from) / STEP
    const all = length.slice(a, b).reduce((x, y) => x + y, 0)
    if (all > room) for (let i = a; i < b; i++) length[i] = Math.max(1, (length[i] * room) / all)
    else {
      const vowel = tokens.slice(a, b).reduce((x, t, i) => x + (t.vowel ? length[a + i] : 0), 0)
      const more = Math.min(DRAWL, 1 + (room - all) / vowel)
      for (let i = a; i < b; i++) if (tokens[i].vowel) length[i] *= more
    }
  })
  // Rounded so that the leftovers never add up.
  let owed = 0
  return length.map((d) => {
    const n = Math.max(1, Math.round(d + owed))
    owed += d - n
    return n
  })
}

/** Where a vowel really begins: the moment the open part of the voice rises fastest near where the plan has it. */
function openings(x: Float32Array, expected: number[]): number[] {
  const y = new Float32Array(x)
  new Filter(biquad('highpass', 450, VOICE_RATE)).run(y)
  new Filter(biquad('lowpass', 3400, VOICE_RATE)).run(y)
  const HOP = 48
  const n = Math.floor(y.length / HOP)
  const loud = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let s = 1e-7
    for (let j = i * HOP; j < (i + 1) * HOP; j++) s += y[j] * y[j]
    loud[i] = s
  }
  // Decibels over 10 ms either side of a moment.
  const db = (i: number) => {
    let s = 0
    for (let j = Math.max(0, i); j < Math.min(n, i + 5); j++) s += loud[j]
    return 10 * Math.log10(s + 1e-7)
  }
  return expected.map((t) => {
    const mid = Math.round((t * VOICE_RATE) / HOP)
    let best = mid, most = -Infinity
    for (let i = mid - 30; i <= mid + 30; i++) {
      const rise = db(i) - db(i - 5) - 0.012 * (i - mid) ** 2
      if (rise > most) { most = rise; best = i }
    }
    return (best * HOP) / VOICE_RATE
  })
}

const GLIDES = new Set<Vowel>(['AW', 'AY', 'EY', 'OW', 'OY'])

export interface SungPhrase {
  /** Seconds in the song of the first sample. */
  from: number
  audio: Float32Array
}

export async function singPhrase(speaker: Speaker, phrase: ScoreSyllable[], voice: SingingVoice): Promise<SungPhrase> {
  const tokens = spell(phrase)
  const ids = tokens.map((t) => t.id)
  const natural = await speaker.plan(ids, voice.style, 0.8)
  const steps = pace(phrase, tokens, natural.durations)
  const plan = await speaker.plan(ids, voice.style, 0.8, steps)

  const starts = [0]
  for (const n of steps) starts.push(starts[starts.length - 1] + n * STEP)
  const planned = phrase.map((_, k) => starts[tokens.findIndex((t) => t.syllable === k && t.vowel)] - AHEAD)
  const closed = phrase.map((_, k) => starts[tokens.findIndex((t) => t.syllable === k && t.vowel) + tokens.filter((t) => t.syllable === k && t.vowel).length] - AHEAD)
  const begin = phrase.map((s) => s.notes[0].from)
  const finish = phrase[phrase.length - 1].notes.at(-1)!.to

  // The model gets the bare melody, hurried or drawn out along with the words.
  const { plain, sung } = melodyOf(phrase, voice)
  const roughly = (t: number) => {
    let k = 0
    while (k + 1 < planned.length && t >= planned[k + 1]) k++
    const [a, b] = [planned[k], planned[k + 1] ?? closed[k]]
    const [u, v] = [begin[k], begin[k + 1] ?? finish]
    return t < a ? u + (t - a) : t > b ? v + (t - b) : u + ((t - a) * (v - u)) / (b - a)
  }
  const f0 = Float32Array.from(plan.f0, (hz, i) => (hz > 40 ? midiToHz(plain(roughly(((i + 0.5) * STEP) / 2))) : hz))
  const spoken = await speaker.speak(ids, voice.style, steps, f0, plan.energy)

  // Find the vowels again in the sound itself, and hold the steady part of each until the next one is due.
  const track = detectPitch(spoken, VOICE_RATE, { minHz: 60, maxHz: 1100 })
  const opens = openings(spoken, planned)
  const holds = phrase.map((s, k) => {
    const vowel = s.phonemes.find(isVowel)
    const a = opens[k], b = Math.max(a + 0.04, Math.min(closed[k], (opens[k + 1] ?? Infinity) - 0.02))
    const [p, q] = vowel && GLIDES.has(vowel) ? [0.2, 0.5] : [0.3, 0.7]
    return voiced(track, a + (b - a) * p, a + (b - a) * q)
  })
  const extra = phrase.map((_, k) => (k + 1 < phrase.length ? begin[k + 1] - begin[k] - (opens[k + 1] - opens[k]) : finish - begin[k] - (closed[k] - opens[k])))
  const from = begin[0] - opens[0]
  const time = timeMap(holds, extra, spoken.length / VOICE_RATE)
  const pulses = findPulses(spoken, VOICE_RATE, track)
  const audio = layOut(spoken, VOICE_RATE, pulses, {
    time,
    shift: (source, at) => {
      const hz = pitchAt(track, source)
      return hz ? sung(from + at) - hzToMidi(hz) : 0
    }
  })
  level(audio, begin.map((t, k) => [t - from, (begin[k + 1] ?? finish) - from]))
  return { from, audio }
}

/** The part of a stretch that has a steady voice, so that it can be held. */
function voiced(track: PitchTrack, a: number, b: number): [number, number] {
  const mid = (a + b) / 2
  if (!pitchAt(track, mid)) return [a, b]
  let lo = mid, hi = mid
  while (lo - 0.003 > a && pitchAt(track, lo - 0.003)) lo -= 0.003
  while (hi + 0.003 < b && pitchAt(track, hi + 0.003)) hi += 0.003
  return [lo, hi]
}

/** Normal speed everywhere, except that each hold lasts `extra` seconds more (or less). */
function timeMap(holds: [number, number][], extra: number[], length: number) {
  const points: [source: number, time: number][] = [[0, 0]]
  let late = 0
  holds.forEach(([a, b], k) => {
    points.push([a, a + late])
    // Even the shortest vowel keeps a little of its middle.
    late += Math.max(extra[k], 0.01 - (b - a))
    points.push([b, b + late])
  })
  points.push([length, length + late])
  const along = (x: number, i: 0 | 1) => {
    const j = (1 - i) as 0 | 1
    let k = 1
    while (k < points.length - 1 && x > points[k][i]) k++
    const [p, q] = [points[k - 1], points[k]]
    return p[j] + (q[i] > p[i] ? ((x - p[i]) * (q[j] - p[j])) / (q[i] - p[i]) : 0)
  }
  return { source: (t: number) => along(t, 1), place: (s: number) => along(s, 0), length: length + late }
}

/** Bring the vowels closer together in loudness, as a singer would on one breath. */
function level(x: Float32Array, spans: [number, number][]) {
  const at = (t: number) => Math.min(x.length, Math.max(0, Math.round(t * VOICE_RATE)))
  const loud = spans.map(([a, b]) => {
    let s = 0
    const to = at(Math.min(b, a + 0.4))
    for (let i = at(a); i < to; i++) s += x[i] * x[i]
    return Math.sqrt(s / Math.max(1, to - at(a)))
  })
  const usual = [...loud].sort((a, b) => a - b)[loud.length >> 1]
  const gain = loud.map((v) => (v > 0 ? Math.min(2.2, Math.max(0.5, (usual / v) ** 0.65)) : 1))
  let k = 0
  let g = gain[0]
  // Change over about 30 ms, just before each vowel.
  const slow = 1 - Math.exp(-1 / (0.01 * VOICE_RATE))
  for (let i = 0; i < x.length; i++) {
    while (k + 1 < spans.length && i / VOICE_RATE > spans[k + 1][0] - 0.03) k++
    g += (gain[k] - g) * slow
    x[i] *= g
  }
}
