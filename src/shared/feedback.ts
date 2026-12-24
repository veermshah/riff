// Measures a finished or half-finished song: how the singing sits on the notes
// and the beat, how the voice sits in the mix, and the shape of the song and
// its words. Everything here is counted, nothing is an opinion.

import { LoudnessMeter } from './loudness'
import { lyricBlocks } from './lyricTiming'
import { singPlan } from './singPlan'
import { countSyllables } from './syllables'
import type { MasterReport } from './master'
import { flatten, kindOf, layout, songSeconds, stepSeconds, totalSteps, type Lane, type Project } from './project'
import { pitchToMidi } from './song'
import { parseKey } from './theory'
import { findNotes, type VoiceNote } from './vocals/notes'
import { guessSyllables } from './vocals/phonemes'
import { detectPitch } from './vocals/pitch'
import { nearestInScale } from './vocals/scale'
import { vocalMelody } from './vocals/tune'

/** A stretch of the song, in steps. */
export interface Stretch {
  from: number
  to: number
}

export interface PitchSpot extends Stretch {
  /** Below zero is flat. */
  cents: number
  /** The line being sung there, if there are lyrics. */
  line?: string
}
export interface TimingSpot extends Stretch {
  /** Below zero is early. */
  ms: number
  line?: string
}

export interface SingingFacts {
  lane: string
  name: string
  /** Seconds of sung notes. */
  sung: number
  pitch: {
    /** How far a typical note is from its pitch, cents. */
    off: number
    /** Whether it leans flat (below zero) or sharp overall, cents. */
    lean: number
    /** Share of the singing within 25 cents, 0..1. */
    inTune: number
    spots: PitchSpot[]
    /** Typical distance as it was sung, before any tuning. */
    raw?: number
  }
  /** Missing when the singing is too free to say where the beat is meant to be. */
  timing?: {
    against: 'melody' | 'grid'
    lean: number
    /** How far a typical note is from that lean, ms. */
    spread: number
    spots: TimingSpot[]
  }
}

export interface SectionFacts extends Stretch {
  slot: string
  section: string
  name: string
  /** LUFS */
  loudness: number
  /** Voice against everything else while singing, dB. */
  voice?: number
}

export interface MixFacts {
  /** Loudness, tone and what mastering had to do. */
  report: MasterReport
  /** How much quieter the song gets when both speakers become one, dB: 0 for a mono mix, about 3 for a very wide one, more when the sides cancel. */
  monoLoss: number
}

export interface ShapeFacts {
  seconds: number
  /** Seconds until someone sings. */
  firstVoice: number | null
  firstChorus: number | null
  /** Different sections, and how much of the song plays something already heard, 0..1. */
  different: number
  repeats: number
  sections: { name: string; from: number; seconds: number }[]
}

export interface WordFacts {
  lines: number
  words: number
  /** Words worth noticing that come back a lot outside the chorus. */
  often: { word: string; times: number }[]
  /** Lines of later verses that don't fit the tune of the first. */
  uneven: { section: string; line: string; syllables: number; like: string; expected: number }[]
  /** Share of lines that rhyme with another line of their section, 0..1. */
  rhymed: number
  titleSung: boolean
  /** Parts with a name but no words. */
  empty: string[]
}

export interface Facts {
  shape: ShapeFacts
  words: WordFacts | null
  singing: SingingFacts[]
  /** Loudness through the song and the voice in it; empty when the song wasn't rendered. */
  sections: SectionFacts[]
  /** Voice against the band over the whole song, dB. */
  voice: number | null
  mix: MixFacts | null
}

const median = (x: number[]) => {
  const s = [...x].sort((a, b) => a - b)
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0
}
const weightedMedian = (list: { v: number; w: number }[]) => {
  const s = [...list].sort((a, b) => a.v - b.v)
  const half = s.reduce((n, x) => n + x.w, 0) / 2
  let sum = 0
  return s.find((x) => (sum += x.w) >= half)?.v ?? 0
}

// ---------------------------------------------------------------------------
// Singing
// ---------------------------------------------------------------------------

/** Lanes that hold somebody's own singing. Doubles and harmonies are made from it, and a computer voice is always on the note. */
export const sungLanes = (p: Project): Lane[] =>
  p.lanes.filter((l) => l.kind === 'vocal' && !l.muted && !l.follows && l.clips.some((c) => ['recorded', 'imported'].includes(l.takes.find((t) => t.id === c.take)?.kind ?? '')))

export interface Sound {
  sampleRate: number
  channels: Float32Array[]
}

/** What a lane plays, in mono, laid out along the song from its first beat. */
export function laneSound(p: Project, lane: Lane, takes: ReadonlyMap<string, Sound>): Sound | null {
  const heard = lane.clips.filter((c) => takes.has(c.take) && !['generated', 'derived'].includes(lane.takes.find((t) => t.id === c.take)?.kind ?? ''))
  if (!heard.length) return null
  const { sampleRate } = takes.get(heard[0].take)!
  const stepSec = stepSeconds(p.bpm)
  const end = Math.max(...heard.map((c) => c.start * stepSec + c.length))
  const out = new Float32Array(Math.ceil(end * sampleRate) + 1)
  for (const c of heard) {
    const { channels, sampleRate: sr } = takes.get(c.take)!
    const at = Math.round(c.start * stepSec * sampleRate)
    const n = Math.min(out.length - at, Math.floor(c.length * sampleRate))
    for (const x of channels) {
      for (let i = 0; i < n; i++) {
        // Takes recorded at another rate are read in between their samples.
        const pos = (c.offset + i / sampleRate) * sr
        const j = Math.floor(pos)
        const a = x[j] ?? 0
        out[at + i] += (a + ((x[j + 1] ?? 0) - a) * (pos - j)) / channels.length
      }
    }
  }
  return { sampleRate, channels: [out] }
}

export const singingIn = (s: Sound): VoiceNote[] => findNotes(detectPitch(s.channels[0], s.sampleRate)).notes

interface Tune { from: number; to: number; midi: number }

const tuneOf = (p: Project): Tune[] => {
  const step = stepSeconds(p.bpm)
  return vocalMelody(flatten(p)).map((n) => ({ from: n.start * step, to: (n.start + n.length) * step, midi: pitchToMidi(n.pitch)! })).sort((a, b) => a.from - b.from)
}

/** Cents between a sung note and the note it was most likely meant to be. */
function centsOff(n: VoiceNote, tune: Tune[], key: ReturnType<typeof parseKey>): number {
  let best: Tune | undefined
  let most = 0
  for (const t of tune) {
    const shared = Math.min(n.to, t.to) - Math.max(n.from, t.from)
    if (shared > most) { most = shared; best = t }
  }
  if (best) {
    const d = n.pitch - best.midi
    // Any octave will do. Further off than this, they are singing something else.
    const off = d - 12 * Math.round(d / 12)
    if (Math.abs(off) < 0.9) return off * 100
  }
  const inKey = n.pitch - nearestInScale(n.pitch, key)
  // A note outside the key is a choice, as long as it is a note.
  return 100 * (Math.abs(inKey) <= 0.7 ? inKey : n.pitch - Math.round(n.pitch))
}

const SHORT_NOTE = 0.12

const heardNotesOf = (notes: VoiceNote[]) => notes.filter((n) => n.to - n.from >= SHORT_NOTE)

/** Typical distance from the note, cents. */
export function pitchOff(p: Project, notes: VoiceNote[]): number {
  const [tune, key] = [tuneOf(p), parseKey(p.key)]
  return weightedMedian(heardNotesOf(notes).map((n) => ({ v: Math.abs(centsOff(n, tune, key)), w: n.to - n.from })))
}

export function singingFacts(p: Project, lane: Pick<Lane, 'id' | 'name'>, notes: VoiceNote[]): SingingFacts | null {
  const stepSec = stepSeconds(p.bpm)
  const tune = tuneOf(p)
  const key = parseKey(p.key)
  const lines = singPlan(p)
  const lineAt = (from: number, to: number) => {
    const mid = (from + to) / 2
    return lines.find((l) => mid >= l.from && mid < l.to)?.text
  }
  const stretch = (list: VoiceNote[]) => {
    const [from, to] = [list[0].from / stepSec, list.at(-1)!.to / stepSec]
    const line = lineAt(from, to)
    return { from, to, ...(line ? { line } : {}) }
  }

  const heard = heardNotesOf(notes).map((n) => ({ n, w: n.to - n.from, v: centsOff(n, tune, key) }))
  const sung = heard.reduce((s, x) => s + x.w, 0)
  if (sung < 1.5) return null
  const lean = weightedMedian(heard)
  const spots: PitchSpot[] = []
  for (let i = 0; i < heard.length; i++) {
    const bad = (x: typeof heard[number] | undefined) => !!x && Math.abs(x.v) >= 30 && Math.sign(x.v) === Math.sign(heard[i].v)
    if (!bad(heard[i])) continue
    let j = i
    while (bad(heard[j + 1]) && heard[j + 1].n.from - heard[j].n.to < 0.6) j++
    const group = heard.slice(i, j + 1)
    spots.push({ ...stretch(group.map((x) => x.n)), cents: Math.round(weightedMedian(group)) })
    i = j
  }
  const worst = spots.sort((a, b) => Math.abs(b.cents) * Math.sqrt(b.to - b.from) - Math.abs(a.cents) * Math.sqrt(a.to - a.from)).slice(0, 6).sort((a, b) => a.from - b.from)

  const timing = timingOf(p, notes, tune, stretch)
  return {
    lane: lane.id, name: lane.name, sung,
    pitch: {
      off: weightedMedian(heard.map((x) => ({ v: Math.abs(x.v), w: x.w }))), lean,
      inTune: heard.filter((x) => Math.abs(x.v) <= 25).reduce((s, x) => s + x.w, 0) / sung, spots: worst
    },
    ...(timing ? { timing } : {})
  }
}

function timingOf(p: Project, notes: VoiceNote[], tune: Tune[], stretch: (n: VoiceNote[]) => Omit<TimingSpot, 'ms'>): SingingFacts['timing'] {
  // Where a note starts out of silence or a consonant is clearer than where one slides into the next.
  const starts = notes.filter((n, i) => n.to - n.from >= 0.08 && (!i || n.from - notes[i - 1].to > 0.025))
  const range = [Math.min(...starts.map((n) => n.from)) - 0.3, Math.max(...starts.map((n) => n.from)) + 0.3]
  const due = tune.filter((t) => t.from >= range[0] && t.from <= range[1])

  let against: 'melody' | 'grid' = 'melody'
  let off = due.flatMap((t) => {
    let best: VoiceNote | undefined
    for (const n of starts) if (!best || Math.abs(n.from - t.from) < Math.abs(best.from - t.from)) best = n
    return best && Math.abs(best.from - t.from) < 0.25 ? [{ n: best, s: best.from - t.from }] : []
  })
  if (off.length < 4 || off.length < starts.length * 0.5) {
    against = 'grid'
    const grid = gridOffsets(p, starts)
    if (!grid) return undefined
    off = grid
  }
  const lean = median(off.map((x) => x.s))
  const spread = median(off.map((x) => Math.abs(x.s - lean)))
  // Free singing has no lean to speak of.
  if (spread > 0.09) return undefined

  // One stray note is a slip; three in a row are a phrase that drags or rushes.
  const local = off.map((_, i) => median(off.slice(Math.max(0, i - 1), i + 2).map((x) => x.s)))
  const astray = (i: number) => i < off.length && Math.abs(local[i]) >= 0.045 && Math.abs(local[i] - lean) >= 0.035 && off[i].s * local[i] > 0
  const spots: TimingSpot[] = []
  for (let i = 0; i < off.length; i++) {
    if (!astray(i)) continue
    let j = i
    while (astray(j + 1) && local[j + 1] * local[i] > 0 && off[j + 1].n.from - off[j].n.to < 1) j++
    const group = off.slice(i, j + 1)
    if (group.length >= 3) spots.push({ ...stretch(group.map((x) => x.n)), ms: Math.round(1000 * median(group.map((x) => x.s))) })
    i = j
  }
  return {
    against, lean: Math.round(lean * 1000), spread: Math.round(spread * 1000),
    spots: spots.sort((a, b) => Math.abs(b.ms) - Math.abs(a.ms)).slice(0, 5).sort((a, b) => a.from - b.from)
  }
}

/** How far each start is from the nearest place on the grid, once the grid is moved to where most of them fall. */
function gridOffsets(p: Project, starts: VoiceNote[]): { n: VoiceNote; s: number }[] | null {
  if (starts.length < 8) return null
  const stepSec = stepSeconds(p.bpm)
  // At quick tempos 16ths are so close together that late and early look the same.
  const unit = stepSec >= 0.14 && !p.swing ? stepSec : stepSec * 2
  const wrap = (s: number) => s - unit * Math.round(s / unit)
  const near = (at: number) => starts.filter((n) => Math.abs(wrap(n.from - at)) < 0.035).length
  let best = 0
  for (let at = -unit / 2; at < unit / 2; at += 0.005) if (near(at) > near(best) || (near(at) === near(best) && Math.abs(at) < Math.abs(best))) best = at
  const share = near(best) / starts.length
  // Some would land there by chance, and with few notes chance does more.
  const chance = 0.07 / unit
  if (share < Math.max(0.45, chance + 2.6 * Math.sqrt((chance * (1 - chance)) / starts.length))) return null
  return starts.map((n) => ({ n, s: best + wrap(n.from - best) })).filter((x) => Math.abs(x.s) < 0.2)
}

// ---------------------------------------------------------------------------
// The mix
// ---------------------------------------------------------------------------

/** Weighted power of every 0.4 seconds, one reading each tenth of a second. */
function powerCurve({ channels, sampleRate }: Sound): number[] {
  const meter = new LoudnessMeter(sampleRate, channels.length)
  meter.push(channels)
  const { steps } = meter
  return steps.slice(3).map((_, i) => (steps[i] + steps[i + 1] + steps[i + 2] + steps[i + 3]) / 4)
}
const powerToLufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity)

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / (x.length || 1)

/** Loudness of each part of the song and how the voice sits in it, from the voice and the band rendered apart. */
export function sectionFacts(p: Project, voice: Sound | null, band: Sound | null): { sections: SectionFacts[]; voice: number | null } {
  const [v, b] = [voice, band].map((s) => (s ? powerCurve(s) : []))
  const at = (x: number[], i: number) => x[i] ?? 0
  const loud = (list: number[]) => {
    const s = list.filter((x) => powerToLufs(x) > -60).sort((x, y) => x - y)
    return s[Math.floor(s.length * 0.9)] ?? Infinity
  }
  const floor = loud(v) / 1000
  const stepSec = stepSeconds(p.bpm)
  const against = (list: number[]): number | undefined => {
    // Singing, as opposed to breaths and the tail of the reverb. Each part is judged by its own level, or a quiet one would only count its loudest words.
    const gate = Math.max(floor, loud(list.map((i) => at(v, i))) / 40)
    const on = list.filter((i) => at(v, i) >= gate)
    if (on.length < 10) return undefined
    const under = mean(on.map((i) => at(b, i)))
    return powerToLufs(under) > -55 ? powerToLufs(mean(on.map((i) => at(v, i)))) - powerToLufs(under) : undefined
  }
  const all: number[] = []
  const sections = layout(p).map(({ slot, section, from, to }): SectionFacts => {
    const [a, z] = [Math.ceil(from * stepSec * 10), Math.max(Math.ceil(from * stepSec * 10) + 1, Math.floor(to * stepSec * 10) - 3)]
    const list = Array.from({ length: z - a }, (_, i) => a + i)
    all.push(...list)
    const rel = against(list)
    return {
      slot: slot.id, section: section.id, name: section.name, from, to,
      loudness: Math.max(-70, powerToLufs(mean(list.map((i) => at(v, i) + at(b, i))))), ...(rel === undefined ? {} : { voice: rel })
    }
  })
  return { sections, voice: against(all) ?? null }
}

/** What is lost when several stereo sounds are played together through one speaker. */
export function monoLoss(sounds: Sound[]): number {
  let [one, two] = [0, 0]
  const n = Math.max(0, ...sounds.map((s) => s.channels[0].length))
  for (let i = 0; i < n; i++) {
    let [l, r] = [0, 0]
    for (const { channels } of sounds) {
      l += channels[0][i] ?? 0
      r += (channels[1] ?? channels[0])[i] ?? 0
    }
    one += ((l + r) * (l + r)) / 2
    two += l * l + r * r
  }
  return two > 1e-9 ? -10 * Math.log10(Math.max(1e-6, one / two)) : 0
}

// ---------------------------------------------------------------------------
// The song on paper
// ---------------------------------------------------------------------------

export function shapeFacts(p: Project, singing?: VoiceNote[]): ShapeFacts {
  const stepSec = stepSeconds(p.bpm)
  const placed = layout(p)
  const guide = vocalMelody(flatten(p))
  const clips = p.lanes.filter((l) => l.kind === 'vocal' && !l.muted).flatMap((l) => l.clips)
  const starts = singing?.length ? singing.map((n) => n.from)
    : clips.length ? clips.map((c) => c.start * stepSec)
    : guide.length ? guide.map((n) => n.start * stepSec)
    : singPlan(p).map((l) => l.from * stepSec)
  const chorus = placed.find((l) => l.section.kind === 'chorus')
  const seen = new Set<string>()
  let again = 0
  for (const { section, from, to } of placed) {
    if (seen.has(section.id)) again += to - from
    seen.add(section.id)
  }
  return {
    seconds: songSeconds(p), firstVoice: starts.length ? Math.min(...starts) : null, firstChorus: chorus ? chorus.from * stepSec : null,
    different: seen.size, repeats: again / Math.max(1, totalSteps(p)),
    sections: placed.map(({ section, from, to }) => ({ name: section.name, from, seconds: (to - from) * stepSec }))
  }
}

const COMMON = new Set(`a an and are as at be been but by can could did do does don't down for from get go got had has have he her here him his how i i'd i'll i'm i've if in into is isn't it it's its
just let like me more my no not now of off oh on one or our out over said say see she should so some still that that's the their them then there they they're this through till to too up us was
wasn't we we're were what when where which while who why will with won't would yeah you you're your yours ooh ah la na hey em gonna wanna every all`.split(/\s+/))
const wordsOf = (line: string) => line.toLowerCase().replace(/[’‘]/g, "'").match(/[\p{L}]+('[\p{L}]+)*/gu) ?? []

const VOWEL = /^(AA|AE|AH|AO|AW|AY|EH|ER|EY|IH|IY|OW|OY|UH|UW)$/
/** The sound a line ends on, from its last vowel. */
function ending(line: string): string {
  const last = wordsOf(line).at(-1) ?? ''
  const ph = guessSyllables(last).flatMap((s) => s.phonemes) as string[]
  const i = ph.reduce((at, x, k) => (VOWEL.test(x) ? k : at), -1)
  return i < 0 ? last : ph.slice(i).join(' ')
}
/** Close enough to sing: the same vowel, with consonants that match or nearly do. */
const rhymes = (a: string, b: string) => a === b || (a.split(' ')[0] === b.split(' ')[0] && (a.replace(/ [SZTD]$/, '') === b.replace(/ [SZTD]$/, '') || /[MN]G?$/.test(a) === /[MN]G?$/.test(b)))

export function wordFacts(p: Project): WordFacts | null {
  const blocks = lyricBlocks(p.lyrics)
  const lines = blocks.flatMap((b) => b.lines)
  if (!lines.length) return null
  const verses = blocks.filter((b) => b.lines.length && kindOf(b.label) !== 'chorus' && kindOf(b.label) !== 'pre-chorus')
  const counts = new Map<string, number>()
  for (const l of verses.flatMap((b) => b.lines)) for (const w of wordsOf(l)) if (w.length > 2 && !COMMON.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1)

  const [first, ...later] = blocks.filter((b) => b.lines.length && kindOf(b.label) === 'verse')
  const uneven = later.flatMap((b) => (b.lines.length === first.lines.length ? b.lines.flatMap((line, i) => {
    const [n, expected] = [countSyllables(line), countSyllables(first.lines[i])]
    return Math.abs(n - expected) >= 4 ? [{ section: b.label, line, syllables: n, like: first.lines[i], expected }] : []
  }) : []))

  let rhymed = 0
  for (const b of blocks) {
    const ends = b.lines.map(ending)
    rhymed += ends.filter((e, i) => ends.some((x, j) => i !== j && wordsOf(b.lines[i]).at(-1) !== wordsOf(b.lines[j]).at(-1) && rhymes(e, x))).length
  }
  const title = wordsOf(p.title).join(' ')
  const labels = new Set(blocks.filter((b) => b.lines.length).map((b) => (kindOf(b.label) === 'chorus' ? 'chorus' : b.label.toLowerCase())))
  return {
    lines: lines.length, words: lines.reduce((n, l) => n + wordsOf(l).length, 0),
    often: [...counts].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([word, times]) => ({ word, times })),
    uneven: uneven.slice(0, 4), rhymed: rhymed / lines.length,
    titleSung: !!title && lines.some((l) => ` ${wordsOf(l).join(' ')} `.includes(` ${title} `)),
    empty: [...new Set(blocks.filter((b) => !b.lines.length && !['intro', 'break', 'outro'].includes(kindOf(b.label)) && !labels.has(kindOf(b.label) === 'chorus' ? 'chorus' : b.label.toLowerCase())).map((b) => b.label))]
  }
}

/** What can be told without listening. */
export const paperFacts = (p: Project): Facts => ({ shape: shapeFacts(p), words: wordFacts(p), singing: [], sections: [], voice: null, mix: null })
