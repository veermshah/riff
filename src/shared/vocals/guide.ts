// What a guide voice sings: the same plan the lyrics on screen follow
// (singPlan.ts), so the voice and the lit-up word always agree.

import { flatten, stepSeconds, type Project } from '../project'
import { singPlan } from '../singPlan'
import { pitchToMidi } from '../song'
import type { Pronouncer } from './pronounce'
import type { ScoreNote, ScoreSyllable } from './singer'
import { vocalMelody } from './tune'

export interface GuideWord {
  text: string
  /** The notes of each of its syllables, in seconds from the start of the song. */
  syllables: ScoreNote[][]
}
export type GuideLine = GuideWord[]

/** Every line that has a melody. Lines that only have a suggested rhythm wait for one. */
export function guideLines(p: Project): GuideLine[] {
  const step = stepSeconds(p.bpm)
  const melody = vocalMelody(flatten(p)).map((n) => ({ midi: pitchToMidi(n.pitch)!, from: n.start, to: n.start + n.length })).sort((a, b) => a.from - b.from)
  return singPlan(p).filter((l) => l.onMelody && l.syllables.every((s) => s.midi !== null)).map((line) => {
    const words = line.words.map((text): GuideWord => ({ text, syllables: [] }))
    for (const s of line.syllables) {
      // A syllable held over several notes moves with them.
      const under = melody.filter((n) => n.from < s.to - 1e-6 && n.to > s.from + 1e-6)
      const notes = (under.length ? under : [{ midi: s.midi!, from: s.from, to: s.to }]).map((n, i, all) => ({
        midi: n.midi, from: Math.max(n.from, s.from) * step, to: Math.min(all[i + 1]?.from ?? s.to, s.to) * step
      }))
      notes[0].from = s.from * step
      words[s.word]?.syllables.push(notes)
    }
    return words.filter((w) => w.syllables.length)
  }).filter((l) => l.length)
}

const lasts = (notes: ScoreNote[]) => notes[notes.length - 1].to - notes[0].from

/** Give every syllable its sounds. Where the dictionary counts a word differently from the plan, its sounds are spread over the planned notes. */
export function scoreOf(line: GuideLine, words: Pick<Pronouncer, 'say'>): ScoreSyllable[] {
  return line.flatMap(({ text, syllables }) => {
    const spoken = words.say(text)
    if (!spoken.length) return []
    const notes = syllables.map((s) => s.map((n) => ({ ...n })))
    // More notes than syllables: hold the last one. "Fire" over two notes is "fi-ire".
    if (notes.length > spoken.length) notes.push(notes.splice(spoken.length - 1).flat())
    // Fewer: two of them share the longest.
    while (notes.length < spoken.length) {
      const i = notes.reduce((b, n, k) => (lasts(n) > lasts(notes[b]) + 1e-9 ? k : b), 0)
      const half = notes[i][0].from + lasts(notes[i]) / 2
      const first = notes[i].filter((n) => n.from < half).map((n) => ({ ...n, to: Math.min(n.to, half) }))
      const second = notes[i].filter((n) => n.to > half).map((n) => ({ ...n, from: Math.max(n.from, half) }))
      notes.splice(i, 1, first, second)
    }
    return spoken.map((s, i) => ({ ...s, begins: i === 0, notes: notes[i] }))
  })
}
