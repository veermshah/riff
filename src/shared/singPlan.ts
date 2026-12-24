import { flatten, kindOf, layout, stepSeconds, type Project, type Section } from './project'
import { lyricsBySlot } from './lyricTiming'
import { STEPS_PER_BAR, clamp, pitchToMidi, type Note } from './song'
import { countSyllables, splitWord, sungWords } from './syllables'
import { vocalMelody } from './vocals/tune'

// Which syllable is sung when. Where there is a guide melody the words go on
// its notes; elsewhere Riff suggests a rhythm that is comfortable to sing.
// Everything that shows, writes or sings lyrics works from this one plan.

export interface SungSyllable {
  text: string
  /** Which word of the line it belongs to. */
  word: number
  /** Steps on the song's timeline. */
  from: number
  to: number
  /** The melody's note, or null when only the rhythm is known. */
  midi: number | null
}

export interface SungLine {
  text: string
  /** Which slot it is sung in. */
  slot: string
  from: number
  to: number
  words: string[]
  syllables: SungSyllable[]
  /** Syllables a second in its busiest stretch. */
  pace: number
  /** How many syllables there is comfortable room for. */
  room: number
  /** On the guide melody, or only a suggestion. */
  onMelody: boolean
}

/** Syllables a second. Most pop is sung at 2 to 4; past 5 it is closer to rap. */
export const FAST = 5
/** What Riff aims for when it suggests a rhythm, in seconds from one syllable to the next. */
const EASY_GAP = 0.4
/** The longest a line lasts comfortably on one breath, more or less (seconds). */
const LINE_SECONDS = 5

/** Too many words for the time there is. */
export const isFast = (l: SungLine) => l.pace > FAST || (l.syllables.length > l.room && l.pace > 3.6)

/** How many bars one line of lyrics takes at this tempo. */
export function lineBars(bpm: number): number {
  const bar = STEPS_PER_BAR * stepSeconds(bpm)
  return [1, 2, 4].reduce((best, n) => (Math.abs(Math.log((n * bar) / LINE_SECONDS)) < Math.abs(Math.log((best * bar) / LINE_SECONDS)) ? n : best))
}

/** Syllables that suit a line this long without a melody to go by, and the most it can take. */
const suits = (seconds: number) => ({ ideal: clamp(Math.round(seconds * 1.7), 3, 12), max: clamp(Math.floor(seconds * 2.6), 4, 16) })

/** The busiest stretch: up to five syllables in a row, from the first to the last. */
function paceOf(starts: number[], stepSec: number): number {
  const span = Math.min(4, starts.length - 1)
  if (span < 1) return 0
  let most = 0
  for (let i = 0; i + span < starts.length; i++) most = Math.max(most, span / Math.max(1e-6, (starts[i + span] - starts[i]) * stepSec))
  return most
}

// ---------------------------------------------------------------------------
// On a melody
// ---------------------------------------------------------------------------

const endOf = (n: Note) => n.start + n.length

/** Share a melody's notes out between lines, breaking where the melody breathes. Returns [first, after last) per line. */
function shareNotes(notes: Note[], counts: number[]): [number, number][] {
  const [N, L] = [notes.length, counts.length]
  /** What it costs to start a line on a note: nothing after a rest, a lot in mid-phrase. */
  const start = notes.map((n, i) => {
    if (!i) return 0
    const rest = n.start - endOf(notes[i - 1])
    return rest >= 4 ? 0 : rest >= 2 ? 0.3 : notes[i - 1].length >= 6 ? 0.8 : n.start % STEPS_PER_BAR === 0 ? 1.6 : 2.5
  })
  /** What it costs to sing on across the rests up to a note, added up. */
  const across = new Float64Array(N + 1)
  notes.forEach((n, i) => {
    const rest = i ? n.start - endOf(notes[i - 1]) : 0
    across[i + 1] = across[i] + (rest >= 4 ? 1.5 : rest >= 2 ? 0.3 : 0)
  })
  /** Places where a phrase starts or the melody ends. */
  const edges = Array.from({ length: N + 1 }, (_, i) => i).filter((i) => i === 0 || i === N || notes[i].start - endOf(notes[i - 1]) >= 2)
  // Holding a word over one or two spare notes is normal; over many it means they weren't meant for it.
  const spare = (n: number) => Math.min(n, 2) + Math.max(0, n - 2) * 1.6
  // best[l][i]: the first l lines placed within the first i notes. `line` is where line l starts, `skip` where unsung notes do.
  const best = Array.from({ length: L + 1 }, () => new Float64Array(N + 1).fill(Infinity))
  const line = Array.from({ length: L + 1 }, () => new Int32Array(N + 1).fill(-1))
  const skip = Array.from({ length: L + 1 }, () => new Int32Array(N + 1).fill(-1))
  best[0][0] = 0
  for (let l = 0; l <= L; l++) {
    for (let i = 0; i <= N; i++) {
      const want = counts[l - 1]
      for (let a = i - 1; l > 0 && a >= l - 1 && i - a <= want * 3 + 6; a--) {
        const have = i - a
        const cost = best[l - 1][a] + start[a] + (have < want ? (want - have) * 1.5 : spare(have - want)) + across[i] - across[a + 1]
        if (cost < best[l][i]) { best[l][i] = cost; line[l][i] = a; skip[l][i] = -1 }
      }
      const pass = (from: number, cost: number) => {
        if (best[l][from] + cost < best[l][i]) { best[l][i] = best[l][from] + cost; skip[l][i] = from }
      }
      // A stray note without a word, or whole phrases without words: an ad lib, or an ending.
      if (i) pass(i - 1, 1.2)
      if (edges.includes(i)) for (const e of edges) if (e < i) pass(e, (i === N ? 0.5 : 1.5) + 0.02 * (i - e))
    }
  }
  const out: [number, number][] = []
  let i = N
  for (let l = L; l > 0; l--) {
    while (skip[l][i] >= 0) i = skip[l][i]
    const a = Math.max(0, line[l][i])
    out.unshift([a, i])
    i = a
  }
  return out
}

interface Moment { from: number; to: number; midi: number | null }

/** Fit a line's notes to its number of syllables: hold over spare ones, repeat long ones. */
function momentsOn(notes: Note[], want: number): Moment[] {
  const out: Moment[] = notes.map((n) => ({ from: n.start, to: endOf(n), midi: pitchToMidi(n.pitch) }))
  while (out.length > want) {
    // Hold the syllable before over the note that needs its own word least: short, and joined to the last one.
    let pick = 1
    let least = Infinity
    for (let i = 1; i < out.length; i++) {
      const need = (out[i].from - out[i - 1].to > 0.5 ? 10 : 0) + (out[i].to - out[i].from) / 4 + (out[i].from % 4 === 0 ? 0.5 : 0) + (i === out.length - 1 ? 0.3 : 0)
      if (need < least) { least = need; pick = i }
    }
    out.splice(pick - 1, 2, { ...out[pick - 1], to: out[pick].to })
  }
  while (out.length < want) {
    const longest = out.reduce((b, m, i) => (m.to - m.from > out[b].to - out[b].from + 1e-9 ? i : b), 0)
    const { from, to, midi } = out[longest]
    const half = to - from >= 2 ? from + Math.ceil((to - from) / 2) : (from + to) / 2
    out.splice(longest, 1, { from, to: half, midi }, { from: half, to, midi })
  }
  return out
}

// ---------------------------------------------------------------------------
// Without a melody
// ---------------------------------------------------------------------------

/** Lay a line over a stretch: a few words per bar, starting with the bar, with time to breathe at the end. */
function suggestRhythm(perWord: number[], from: number, span: number, stepSec: number): Moment[] {
  const total = perWord.reduce((a, b) => a + b, 0)
  const bars = Math.max(1, Math.round(span / STEPS_PER_BAR))
  // At least two syllables in a bar, or the words fall apart.
  const groups = clamp(Math.floor(total / 2), 1, bars)
  const each = span / groups
  const share: number[] = Array(groups).fill(0)
  let sung = 0
  for (const n of perWord) {
    // A word goes where its middle falls.
    share[Math.min(groups - 1, Math.floor(((sung + n / 2) / total) * groups))] += n
    sung += n
  }
  return share.flatMap((k, g): Moment[] => {
    if (!k) return []
    const t0 = from + g * each
    const breath = g === groups - 1 ? Math.min(3, each / 5) : Math.min(1, each / 10)
    const room = each - breath
    // The last syllable is held, so it needs at least an eighth.
    const fits = [8, 6, 4, 3, 2, 1].filter((u) => (k - 1) * u + Math.min(u, 2) <= room)
    const unit = fits.length ? fits.reduce((a, b) => (Math.abs(Math.log((b * stepSec) / EASY_GAP)) < Math.abs(Math.log((a * stepSec) / EASY_GAP)) ? b : a)) : room / k
    return Array.from({ length: k }, (_, i) => ({
      from: t0 + i * unit, to: i === k - 1 ? Math.min(t0 + room, t0 + i * unit + Math.max(unit, 1.2 / stepSec)) : t0 + (i + 1) * unit, midi: null
    }))
  })
}

// ---------------------------------------------------------------------------
// The whole song
// ---------------------------------------------------------------------------

function makeLine(text: string, slot: string, moments: Moment[], stepSec: number, room: number, onMelody: boolean): SungLine {
  const words = sungWords(text)
  const pieces = words.flatMap((w, word) => splitWord(w).map((t) => ({ text: t, word })))
  const syllables = moments.map((m, i) => ({ ...m, text: pieces[i]?.text ?? '', word: pieces[i]?.word ?? Math.max(0, words.length - 1) }))
  return {
    text, slot, words, syllables, room, onMelody, from: moments[0].from, to: moments[moments.length - 1].to,
    pace: paceOf(moments.map((m) => m.from), stepSec)
  }
}

export function singPlan(p: Project): SungLine[] {
  const melody = vocalMelody(flatten(p))
  const stepSec = stepSeconds(p.bpm)
  const words = lyricsBySlot(p)
  const out: SungLine[] = []
  for (const { slot, from, to } of layout(p)) {
    const lines = (words.get(slot.id) ?? []).filter((l) => sungWords(l).length)
    if (!lines.length) continue
    const perWord = lines.map((l) => sungWords(l).map((w) => splitWord(w).length))
    const counts = perWord.map((w) => w.reduce((a, b) => a + b, 0))
    const notes = melody.filter((n) => n.start >= from && n.start < to).sort((a, b) => a.start - b.start)
    if (notes.length >= lines.length) {
      const shares = shareNotes(notes, counts)
      lines.forEach((text, i) => {
        const [a, b] = shares[i]
        out.push(makeLine(text, slot.id, momentsOn(notes.slice(a, b), counts[i]), stepSec, b - a, true))
      })
      continue
    }
    // Lines tend to fill whole bars, and rarely more than four.
    const share = (to - from) / lines.length
    const span = share >= STEPS_PER_BAR ? Math.min(4, Math.floor(share / STEPS_PER_BAR)) * STEPS_PER_BAR : share
    // With bars to spare, sing the line in the time it needs and rest for the others.
    const usual = Math.min(span, lineBars(p.bpm) * STEPS_PER_BAR)
    lines.forEach((text, i) => {
      const takes = counts[i] <= suits(usual * stepSec).max ? usual : span
      out.push(makeLine(text, slot.id, suggestRhythm(perWord[i], from + i * span, takes, stepSec), stepSec, suits(span * stepSec).max, false))
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Room for words, for whoever writes them
// ---------------------------------------------------------------------------

export interface LineRoom {
  ideal: number
  max: number
}

export interface LyricRoom {
  section: string
  bars: number
  seconds: number
  /** How often it comes in the song. */
  times: number
  /** Usually has no words: an intro, a break. */
  quiet: boolean
  /** The melody is written, so `lines` are its phrases. */
  melody: boolean
  lines: LineRoom[]
}

/** The phrases of a melody: runs of notes between breaths. */
function phrases(notes: Note[]): Note[][] {
  const out: Note[][] = []
  notes.forEach((n, i) => {
    const before = notes[i - 1]
    const rest = before ? n.start - endOf(before) : 0
    const cur = out.at(-1)
    // A short pause after two or three notes is a comma, not a new line.
    if (!cur || rest >= 4 || (cur.length >= 4 && (rest >= 2 || before.length >= 8))) out.push([n])
    else cur.push(n)
  })
  return out
}

/** How many lines, and how long, each section of the song has room for. */
export function lyricRoom(p: Project): LyricRoom[] {
  const stepSec = stepSeconds(p.bpm)
  const melody = vocalMelody(flatten(p))
  const placed = layout(p)
  const seen = new Set<string>()
  return placed.flatMap(({ section, from, to }): LyricRoom[] => {
    if (seen.has(section.id)) return []
    seen.add(section.id)
    const seconds = (to - from) * stepSec
    const notes = melody.filter((n) => n.start >= from && n.start < to).sort((a, b) => a.start - b.start)
    const sung = notes.length >= 3
    const bars = Math.min(lineBars(p.bpm), section.bars)
    const lines = sung
      ? phrases(notes).map((x) => ({ ideal: x.length, max: x.length + 1 }))
      : Array.from({ length: Math.max(1, Math.round(section.bars / bars)) }, () => suits(bars * STEPS_PER_BAR * stepSec))
    return [{ section: section.name, bars: section.bars, seconds, times: placed.filter((l) => l.section.id === section.id).length, quiet: isQuiet(section) && !sung, melody: sung, lines }]
  })
}

const isQuiet = (s: Section) => ['intro', 'break', 'outro'].includes(kindOf(s.name))

/** The same in words, for an AI. */
export function describeRoom(rooms: LyricRoom[], bpm: number): string {
  const any = suits(lineBars(bpm) * STEPS_PER_BAR * stepSeconds(bpm))
  const line = (r: LyricRoom) => {
    const head = `- ${r.section}: ${r.bars} bars, ${Math.round(r.seconds)} seconds${r.times > 1 ? `, plays ${r.times} times` : ''}.`
    if (r.quiet) return `${head} Usually instrumental; leave it without words unless asked.`
    if (r.melody) return `${head} The melody is written. It has ${r.lines.length} phrase${r.lines.length === 1 ? '' : 's'}: write one line for each, with ${r.lines.map((l) => l.ideal).join(', ')} syllables.`
    const { ideal, max } = r.lines[0]
    return `${head} Room for ${r.lines.length} line${r.lines.length === 1 ? '' : 's'} of about ${ideal} syllables, never more than ${max}.`
  }
  return `How the words have to fit the music, at ${bpm} bpm:
${rooms.map(line).join('\n')}
- Anywhere else: lines of about ${any.ideal} syllables, never more than ${any.max}.`
}

export interface Misfit {
  section: number
  line: number
  text: string
  syllables: number
  max: number
}

/** Lines with more syllables than there is time to sing. */
export function misfits(sections: { label: string; lines: { text: string; mine?: boolean }[] }[], rooms: LyricRoom[], bpm: number): Misfit[] {
  const any = suits(lineBars(bpm) * STEPS_PER_BAR * stepSeconds(bpm))
  const words = rooms.filter((r) => !r.quiet)
  return sections.flatMap((s, section) => {
    const same = (r: LyricRoom) => r.section.toLowerCase() === s.label.toLowerCase()
    const kind = kindOf(s.label)
    const room = rooms.find(same) ?? (kind === 'other' ? undefined : words.find((r) => kindOf(r.section) === kind)) ?? (words.length === 1 ? words[0] : undefined)
    return s.lines.flatMap(({ text }, line) => {
      const syllables = countSyllables(text)
      const { max } = room ? room.lines[line % room.lines.length] : any
      return syllables > max ? [{ section, line, text, syllables, max }] : []
    })
  })
}
