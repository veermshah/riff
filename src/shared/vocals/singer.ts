// A singing voice from a speaking one.
//
// Kokoro is a small speech model that first plans how long every sound lasts
// and how the pitch moves, and then speaks that plan. Riff writes the plan
// instead: every vowel starts on its note and lasts as long as the note, the
// consonants keep their natural length in front of it, and the pitch is the
// melody with the small slides and the vibrato a singer has.

import { isVowel, type Phoneme } from './phonemes'
import type { SungNote } from './sing'

/** Seconds in one step of the model's plan, and in one step of its pitch. */
export const STEP = 0.025
export const MODEL_RATE = 24000

export interface Plan {
  durations: Float32Array
  /** Hz, two per step. */
  f0: Float32Array
  /** Loudness as the model thinks of it, two per step. */
  energy: Float32Array
}

/** The two halves of the model. */
export interface Speaker {
  /** Plans a phrase. With `steps` it plans around those lengths. */
  plan(ids: number[], voice: Float32Array, steps?: number[]): Promise<Plan>
  speak(ids: number[], voice: Float32Array, steps: number[], f0: Float32Array, energy: Float32Array): Promise<Float32Array>
}

// ---------------------------------------------------------------------------
// Spelling sounds the way the model learned them
// ---------------------------------------------------------------------------

const SOUND: Record<Phoneme, string> = {
  AA: 'ɑ', AE: 'æ', AH: 'ʌ', AO: 'ɔ', AW: 'W', AY: 'I', EH: 'ɛ', ER: 'ɜɹ', EY: 'A', IH: 'ɪ', IY: 'i', OW: 'O', OY: 'Y', UH: 'ʊ', UW: 'u',
  B: 'b', CH: 'ʧ', D: 'd', DH: 'ð', F: 'f', G: 'ɡ', HH: 'h', JH: 'ʤ', K: 'k', L: 'l', M: 'm', N: 'n', NG: 'ŋ', P: 'p', R: 'ɹ', S: 's', SH: 'ʃ',
  T: 't', TH: 'θ', V: 'v', W: 'w', Y: 'j', Z: 'z', ZH: 'ʒ'
}
const TOKENS: Record<string, number> = {
  $: 0, ',': 3, '.': 4, ' ': 16, A: 24, I: 25, O: 31, W: 39, Y: 41, b: 44, d: 46, f: 48, h: 50, i: 51, j: 52, k: 53, l: 54, m: 55, n: 56, p: 58, s: 61, t: 62, u: 63, v: 64, w: 65, z: 68,
  'ɑ': 69, 'æ': 72, 'ɔ': 76, 'ð': 81, 'ʤ': 82, 'ə': 83, 'ɛ': 86, 'ɜ': 87, 'ɡ': 92, 'ɪ': 102, 'ŋ': 112, 'θ': 119, 'ɹ': 123, 'ʃ': 131, 'ʧ': 133, 'ʊ': 135, 'ʌ': 138, 'ʒ': 147, 'ˈ': 156, 'ˌ': 157
}


const STRESS = new Set([TOKENS['ˈ'], TOKENS['ˌ']])

type Role = 'pad' | 'gap' | 'onset' | 'vowel' | 'coda'

interface Token {
  id: number
  role: Role
  /** Which syllable of the phrase it belongs to; -1 for the silence around it. */
  syllable: number
}

/** A syllable with the notes it is sung on. */
interface Sung {
  phonemes: Phoneme[]
  begins: boolean
  stress: 0 | 1 | 2
  notes: SungNote[]
}

export interface SingerVoice {
  /** The model's description of the speaker: 256 numbers for every length of phrase. */
  style: Float32Array
  /** Semitones the melody is moved for this voice. */
  shift: number
  /** Cents either side. */
  vibrato: number
}

/** Longest stretch planned in one go, seconds. Singers breathe about this often too. */
const BREATH = 9
/** Silence before and after a phrase, in steps. */
const LEAD = 10
const TAIL = 10

/** Cut the score where the singer would breathe. */
export function phrases(score: SungNote[]): Sung[][] {
  const out: Sung[][] = []
  let cur: Sung[] = []
  let last: SungNote | null = null
  for (const n of [...score].sort((a, b) => a.start - b.start)) {
    const rest = last ? n.start - (last.start + last.dur) : 0
    const long = cur.length && n.start + n.dur - cur[0].notes[0].start > BREATH
    if (cur.length && n.phonemes.length && (rest > 0.3 || (long && n.begins !== false && rest > 0.02) || (long && n.start - cur[0].notes[0].start > BREATH * 1.4))) {
      out.push(cur)
      cur = []
    }
    if (n.phonemes.length || !cur.length) cur.push({ phonemes: n.phonemes.length ? n.phonemes : ['AA'], begins: n.begins ?? true, stress: n.stress ?? 1, notes: [n] })
    else cur[cur.length - 1].notes.push(n)
    last = n
  }
  if (cur.length) out.push(cur)
  return out
}

function spell(phrase: Sung[]): Token[] {
  const tokens: Token[] = [{ id: TOKENS.$, role: 'pad', syllable: -1 }]
  const put = (chars: string, role: Role, syllable: number) => { for (const c of chars) tokens.push({ id: TOKENS[c], role, syllable }) }
  phrase.forEach((s, k) => {
    if (k && s.begins) put(' ', 'gap', k)
    const v = s.phonemes.findIndex(isVowel)
    const at = v < 0 ? 0 : v
    for (const p of s.phonemes.slice(0, at)) put(SOUND[p], 'onset', k)
    const X = (globalThis as any).X ?? {}
    const vowel = s.phonemes[at]
    const sound = !s.stress && vowel === 'AH' ? 'ə' : !s.stress && vowel === 'ER' ? 'əɹ' : SOUND[vowel]
    const mark = s.stress ? (s.stress === 1 ? 'ˈ' : 'ˌ') : X.always ? 'ˌ' : ''
    const first = (X.split && ({ I: 'ɑ', W: 'æ', A: 'ɛ', O: 'ɔ', Y: 'ɔ' } as any)[sound[0]]) || sound[0]
    const from = tokens.length
    put(mark + (X.v === 'double' ? first : X.v === 'triple' ? first + first : '') + sound, 'vowel', k)
    // which token holds
    const hold = X.v === 'mark' ? 0 : X.v === 'double' ? mark.length : X.v === 'triple' ? mark.length + 1 : mark.length
    ;(tokens[Math.min(tokens.length - 1, from + hold)] as any).hold = true
    for (const p of s.phonemes.slice(at + 1)) put(SOUND[p], 'coda', k)
  })
  put('.', 'pad', -1)
  tokens.push({ id: TOKENS.$, role: 'pad', syllable: -1 })
  return tokens
}

/** How many steps every token gets. Boundaries are placed on the clock first, so rounding never adds up. */
function timing(phrase: Sung[], tokens: Token[], natural: Float32Array, from: number): number[] {
  const long = tokens.map((t, i) => (t.role === 'gap' ? 0 : Math.min(8, Math.max(1, natural[i])) * STEP))
  const sum = (k: number, role: Role) => tokens.reduce((a, t, i) => a + (t.syllable === k && t.role === role ? long[i] : 0), 0)
  const ends = new Array<number>(tokens.length)
  const share = (k: number, role: Role, a: number, b: number) => {
    const mine = tokens.flatMap((t, i) => (t.syllable === k && t.role === role ? [i] : []))
    const total = mine.reduce((x, i) => x + long[i], 0)
    // A long note holds the vowel itself, not the way into it or out of it.
    const held = role === 'vowel' && b - a > total ? mine.find((i) => (tokens[i] as any).hold) : undefined
    let at = a
    for (const i of mine) {
      at += held === undefined ? (total ? (long[i] / total) * (b - a) : 0) : long[i] + (i === held ? b - a - total : 0)
      ends[i] = at
    }
  }
  // Everything before the first vowel.
  const start = phrase[0].notes[0].start
  ends[0] = start - sum(0, 'onset')
  share(0, 'onset', ends[0], start)
  phrase.forEach((s, k) => {
    const last = s.notes[s.notes.length - 1]
    const a = s.notes[0].start
    const next = phrase[k + 1]
    const b = next ? next.notes[0].start : last.start + last.dur + 0.05
    let coda = sum(k, 'coda')
    let onset = next ? sum(k + 1, 'onset') : 0
    // Fast words: the consonants give way together, so the vowel is always heard.
    const room = (b - a) * 0.55
    if (coda + onset > room) {
      const f = room / (coda + onset)
      coda *= f
      onset *= f
    }
    const close = Math.min(b - onset, Math.max(last.start + last.dur + coda * 0.4, a + coda + 0.08))
    share(k, 'vowel', a, close - coda)
    share(k, 'coda', close - coda, close)
    if (next) {
      const gap = tokens.findIndex((t) => t.syllable === k + 1 && t.role === 'gap')
      // Without a word between them, a rest is filled by holding on.
      if (gap >= 0) ends[gap] = b - onset
      share(k + 1, 'onset', b - onset, b)
    } else {
      ends[tokens.length - 2] = close + STEP * 2
      ends[tokens.length - 1] = close + STEP * (2 + TAIL)
    }
  })
  const steps: number[] = []
  let done = 0
  ends.forEach((end) => {
    const to = Math.max(done, Math.round((end - from) / STEP))
    steps.push(to - done)
    done = to
  })
  return steps
}

/** The melody the way a voice moves through it: slides, a scoop at the start of a phrase, late vibrato, and never quite still. */
export function sungPitch(phrase: Sung[], voice: Pick<SingerVoice, 'shift' | 'vibrato'>): (t: number) => number {
  const notes = phrase.flatMap((s) => s.notes)
  const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x))
  let k = 0
  return (t) => {
    if (t < notes[k].start) k = 0
    while (k + 1 < notes.length && t >= notes[k + 1].start - 0.045) k++
    const n = notes[k]
    let m = n.midi
    const p = notes[k - 1]
    if (p && n.start - p.start - p.dur < 0.3) m = p.midi + (n.midi - p.midi) * ease((t - n.start + 0.045) / 0.075)
    else m -= 0.8 * (1 - ease((t - n.start + 0.03) / 0.11))
    const held = t - n.start
    if (n.dur > 0.45) m += (voice.vibrato / 100) * ease((held - 0.28) / 0.35) * Math.sin(2 * Math.PI * 5.5 * (held - 0.28))
    m += 0.05 * Math.sin(2.1 * t + 1) * Math.sin(0.83 * t)
    return m + voice.shift
  }
}

/** Sing one phrase. `from` is the time of the first sample. */
export async function singPhrase(speaker: Speaker, phrase: Sung[], voice: SingerVoice): Promise<{ from: number; audio: Float32Array; tokens: Token[]; steps: number[]; plan: Plan }> {
  const tokens = spell(phrase)
  const ids = tokens.map((t) => t.id)
  const natural = await speaker.plan(ids, voice.style)
  const onset = tokens.reduce((a, t, i) => a + (t.syllable === 0 && t.role === 'onset' ? Math.max(1, natural.durations[i]) * STEP : 0), 0)
  const from = phrase[0].notes[0].start - onset - LEAD * STEP
  const steps = timing(phrase, tokens, natural.durations, from)
  const plan = await speaker.plan(ids, voice.style, steps)
  const pitch = sungPitch(phrase, voice)
  const f0 = new Float32Array(plan.f0)
  const energy = new Float32Array(plan.energy)
  let at = 0
  tokens.forEach((t, i) => {
    for (let j = at * 2; j < (at + steps[i]) * 2; j++) {
      const time = from + ((j + 0.5) * STEP) / 2
      if (t.role === 'pad') continue
      f0[j] = 440 * 2 ** ((pitch(time) - 69) / 12)
      if (t.role === 'vowel') energy[j] = Math.max(7, energy[j])
    }
    at += steps[i]
  })
  return { from, audio: await speaker.speak(ids, voice.style, steps, f0, energy), tokens, steps, plan: { durations: natural.durations, f0, energy } }
}
