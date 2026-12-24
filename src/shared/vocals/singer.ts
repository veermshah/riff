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
import { detectPitch, hzToMidi, midiToHz, pitchAt } from './pitch'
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
  /** A machine: straight from note to note, doubled an octave down. */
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
  $: 0, ',': 3, '.': 4, ' ': 16, A: 24, I: 25, O: 31, W: 39, Y: 41, b: 44, d: 46, f: 48, h: 50, i: 51, j: 52, k: 53, l: 54, m: 55, n: 56, p: 58, s: 61, t: 62, u: 63, v: 64, w: 65, z: 68,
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
  // Left to end there, the last word would trail off in a tired, creaky voice.
  // It is followed by two more that are cut off again.
  put(', ænd ðɛn.$', -1)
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
/** Shortest vowel, steps. */
const LEAST = 4
/** How loud an open vowel is on the model's scale. */
const FULL = 8

/** Steps for every token: speech, a little drawn out on long notes and hurried on short ones. */
function pace(phrase: ScoreSyllable[], tokens: Token[], natural: Float32Array): number[] {
  const length = Array.from(natural, (d) => Math.max(1, d))
  // The little words get a real vowel too: they have a note of their own.
  phrase.forEach((_, k) => {
    const vowel = tokens.flatMap((t, i) => (t.syllable === k && t.vowel ? [i] : []))
    const short = LEAST / vowel.reduce((x, i) => x + length[i], 0)
    if (short > 1) for (const i of vowel) length[i] *= short
  })
  phrase.forEach((s, k) => {
    // From this vowel to the next, or to the end of the phrase.
    const a = tokens.findIndex((t) => t.syllable === k && t.vowel)
    const b = k + 1 < phrase.length ? tokens.findIndex((t) => t.syllable === k + 1 && t.vowel) : tokens.findIndex((t, i) => i > a && t.syllable < 0)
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

/** How loud the open part of the voice is around a moment, in dB. Consonants are weak between 450 and 3400 Hz. */
function openness(x: Float32Array): (t: number) => number {
  const y = new Float32Array(x)
  new Filter(biquad('highpass', 450, VOICE_RATE)).run(y)
  new Filter(biquad('lowpass', 3400, VOICE_RATE)).run(y)
  const HOP = 48
  const total = new Float64Array(Math.floor(y.length / HOP) + 1)
  for (let i = 1; i < total.length; i++) {
    let s = 0
    for (let j = (i - 1) * HOP; j < i * HOP; j++) s += y[j] * y[j]
    total[i] = total[i - 1] + s
  }
  // The 10 ms that start here.
  return (t) => {
    const i = Math.min(total.length - 6, Math.max(0, Math.round((t * VOICE_RATE) / HOP)))
    return 10 * Math.log10((total[i + 5] - total[i]) / (5 * HOP) + 1e-9)
  }
}

/** Where a vowel really begins: the moment the voice opens fastest, near where the plan has it. */
function opening(open: (t: number) => number, expected: number): number {
  let best = expected, most = -Infinity
  for (let d = -0.05; d <= 0.05; d += 0.002) {
    const after = open(expected + d)
    const score = Math.min(20, after - open(expected + d - 0.01)) + 0.35 * after - 6000 * d * d
    if (score > most) { most = score; best = expected + d }
  }
  return best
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
  const f0 = new Float32Array(plan.f0)
  const energy = new Float32Array(plan.energy)
  const last = closed[closed.length - 1]
  tokens.forEach((t, i) => {
    if (t.syllable < 0) return
    for (let j = 2 * Math.round(starts[i] / STEP); j < 2 * Math.round(starts[i + 1] / STEP); j++) {
      const at = ((j + 0.5) * STEP) / 2
      f0[j] = midiToHz(plain(roughly(at)))
      // Speech trails off at the end of a sentence. A held note must not.
      if (at > planned[t.syllable] && at < Math.min(last, closed[t.syllable])) energy[j] = Math.max(FULL, energy[j])
    }
  })
  const whole = await speaker.speak(ids, voice.style, steps, f0, energy)
  const tail = tokens.findIndex((t, i) => i > 0 && t.syllable < 0)
  const spoken = cut(whole, starts[tail] - 0.04, starts[tail + 2])

  // Find the vowels again in the sound itself, and hold the steady part of each until the next one is due.
  const open = openness(spoken)
  const opens = planned.map((t) => opening(open, t))
  // What was asked for is what was sung; listening only tells where there is a voice at all.
  const track = detectPitch(spoken, VOICE_RATE, { minHz: 60, maxHz: 1100 })
  track.f0.forEach((hz, i) => {
    const t = track.offset + i * track.hop
    const vowel = opens.some((o, k) => t > o + 0.01 && t < closed[k])
    const asked = midiToHz(plain(roughly(t)))
    if ((hz || vowel) && !(Math.abs(Math.log2(hz / asked)) < 0.08)) track.f0[i] = asked
  })
  const holds = phrase.map((s, k): [number, number] => {
    const vowel = s.phonemes.find(isVowel)
    const a = opens[k], b = Math.max(a + 0.04, Math.min(closed[k], (opens[k + 1] ?? Infinity) - 0.02))
    // Singers stay on the first half of "ay" and "oh", and close it at the end.
    const [p, q] = vowel && GLIDES.has(vowel) ? [0.15, 0.5] : [0.25, 0.75]
    // Within that, the stretch around its loudest moment.
    let mid = a + (b - a) * p, top = -Infinity
    for (let t = mid; t <= a + (b - a) * q; t += 0.004) {
      const v = pitchAt(track, t) ? (open(t - 0.012) + open(t) + open(t + 0.012)) / 3 : -Infinity
      if (v > top) { top = v; mid = t }
    }
    let lo = mid, hi = mid
    const steady = (t: number) => t > a + 0.01 && t < b - 0.01 && pitchAt(track, t) > 0 && open(t) > top - 4
    while (hi - lo < (b - a) * 0.45) {
      const more = steady(lo - 0.004), on = steady(hi + 0.004)
      if (more) lo -= 0.004
      if (on) hi += 0.004
      if (!more && !on) break
    }
    return [lo, Math.max(hi, lo + 0.012)]
  })
  const extra = phrase.map((_, k) => (k + 1 < phrase.length ? begin[k + 1] - begin[k] - (opens[k + 1] - opens[k]) : finish - begin[k] - (closed[k] - opens[k])))
  const from = begin[0] - opens[0]
  const time = timeMap(holds, extra, spoken.length / VOICE_RATE)
  const pulses = findPulses(spoken, VOICE_RATE, track)
  const lay = (by: number, formant = 0) => layOut(spoken, VOICE_RATE, pulses, {
    time, formant,
    shift: (source, at) => {
      const hz = pitchAt(track, source)
      return hz ? sung(from + at) - hzToMidi(hz) + by : 0
    }
  })
  const audio = lay(0)
  // The machine sings with its own shadow, an octave down.
  if (voice.robot) lay(-12, -2).forEach((v, i) => { audio[i] = 0.8 * audio[i] + 0.55 * v })
  level(audio, begin.map((t, k) => [t - from, (begin[k + 1] ?? finish) - from]))
  return { from, audio }
}

/** End the sound at its quietest moment between two times. */
function cut(x: Float32Array, a: number, b: number): Float32Array {
  const N = 240
  let end = x.length, least = Infinity
  for (let i = Math.round(a * VOICE_RATE); i < Math.min(x.length - N, b * VOICE_RATE); i += N / 2) {
    let s = 0
    for (let j = i; j < i + N; j++) s += x[j] * x[j]
    if (s < least) { least = s; end = i + N }
  }
  const out = x.slice(0, end)
  for (let i = 1; i <= N; i++) out[end - i] *= i / N
  return out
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
  // Speech spits its t's and k's; sung quietly over music they would be all you hear.
  const tops = spans.map(([a, b]) => x.subarray(at(a + 0.03), at(Math.min(b, a + 0.4))).reduce((m, v) => Math.max(m, Math.abs(v)), 0)).sort((a, b) => a - b)
  tame(x, 1.1 * tops[tops.length >> 1])
}

/** Turn down whatever is louder than `most`, moment by moment. */
function tame(x: Float32Array, most: number) {
  const N = 48
  const top = new Float32Array(Math.ceil(x.length / N) + 1)
  for (let i = 0; i < x.length; i++) top[Math.floor(i / N)] = Math.max(top[Math.floor(i / N)], Math.abs(x[i]))
  const gain = top.map((v) => (v > most ? most / v : 1))
  // Between blocks the gain slides, so each side of a joint uses the smaller one.
  const joint = (i: number) => Math.min(gain[Math.max(0, i - 1)], gain[Math.min(gain.length - 1, i)])
  for (let i = 0; i < x.length; i++) {
    const b = Math.floor(i / N)
    const u = i / N - b
    x[i] *= joint(b) + (joint(b + 1) - joint(b)) * u
  }
}
