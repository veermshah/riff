// The measurements in plain words, with something to do about them where there
// is something to do. This is what you see without an AI, and what one starts from.

import type { Facts } from './feedback'
import { barOf, checkFix, type Fix } from './fixes'
import { kindOf, layout, stepSeconds, type Project } from './project'
import { presetOf } from './vocals/tune'

export type Topic = 'voice' | 'mix' | 'shape' | 'words'

export interface Reading {
  topic: Topic
  /** good: leave it. fix: worth a look. note: just so you know. */
  kind: 'good' | 'fix' | 'note'
  text: string
  /** Where to listen, in steps. */
  at?: number
  fix?: Fix
}

/** How much louder the voice usually is than the band. Gerdes and Siedenburg (2023) measured about 1 dB in hits since the 1970s, more in country and rap, about 0 in rock. */
export const VOICE_USUAL = 1
const VOICE_LOW = -3
const VOICE_HIGH = 6

const clock = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`
const db = (v: number) => `${Math.abs(v) < 10 ? Math.round(Math.abs(v) * 10) / 10 : Math.round(Math.abs(v))} dB`
const pct = (v: number) => `${Math.round(v * 100)}%`
const list = (x: string[]) => (x.length < 2 ? x.join('') : `${x.slice(0, -1).join(', ')} and ${x.at(-1)}`)

/** "0:20, bar 9 (Chorus)" */
export function placeName(p: Project, step: number): string {
  const l = layout(p).find((x) => step >= x.from && step < x.to)
  return `${clock(step * stepSeconds(p.bpm))}, bar ${barOf(step)}${l ? ` (${l.section.name})` : ''}`
}

export function readings(f: Facts, p: Project): Reading[] {
  const out: Reading[] = []
  const add = (topic: Topic, kind: Reading['kind'], text: string, extra: { at?: number; fix?: Fix } = {}) => {
    const fix = extra.fix && checkFix(extra.fix, p)
    out.push({ topic, kind, text, ...(extra.at !== undefined ? { at: extra.at } : {}), ...(fix ? { fix } : {}) })
  }
  singing(f, p, add)
  mix(f, p, add)
  shape(f, p, add)
  words(f, p, add)
  return out
}

type Add = (topic: Topic, kind: Reading['kind'], text: string, extra?: { at?: number; fix?: Fix }) => void

function singing(f: Facts, p: Project, add: Add) {
  for (const s of f.singing) {
    const who = f.singing.length > 1 ? `${s.name}: ` : ''
    const say = (t: string) => (who ? who + t : t[0].toUpperCase() + t.slice(1))
    const takes = p.lanes.find((l) => l.id === s.lane)?.takes.filter((t) => t.kind === 'recorded') ?? []
    const next = takes.every((t) => !t.tune.on) ? 'natural' : takes.some((t) => ['natural', null].includes(presetOf(t.tune))) ? 'pop' : 'tight'
    const { off, lean, inTune, spots, raw } = s.pitch
    const leans = Math.abs(lean) >= 12 ? `, mostly ${lean < 0 ? 'flat' : 'sharp'}` : ''
    const before = raw !== undefined && raw - off >= 4 ? ` Before tuning it was ${Math.round(raw)}.` : ''
    if (off <= 12 && inTune >= 0.85) add('voice', 'good', say(`your singing is in tune: ${pct(inTune)} of it is within a quarter of a semitone, and a typical note is ${Math.round(off)} cents off.${before}`))
    else add('voice', off > 18 || inTune < 0.7 ? 'fix' : 'note', say(`a typical note is ${Math.round(off)} cents off${leans}, and ${pct(inTune)} of the singing is within a quarter of a semitone. (100 cents is one key on a piano.)${before}`), off > 18 || inTune < 0.7 ? { fix: { do: 'tune', lane: s.lane, preset: next } } : {})
    for (const x of spots.slice(0, 4)) {
      add('voice', 'fix', `${say(`${Math.abs(x.cents)} cents ${x.cents < 0 ? 'flat' : 'sharp'} at ${placeName(p, x.from)}`)}${x.line ? `, on “${x.line}”` : ''}.`, { at: x.from, fix: { do: 'tune', lane: s.lane, preset: next } })
    }
    const t = s.timing
    if (!t) continue
    const target = t.against === 'melody' ? 'the written melody' : 'the beat'
    if (Math.abs(t.lean) >= 40) {
      add('voice', 'fix', say(`the whole vocal sits ${Math.abs(t.lean)} ms ${t.lean > 0 ? 'behind' : 'ahead of'} ${target}, by about the same amount all the way through. That is usually the recording delay and not you: measure it once in Audio setup, and move this take now.`), { fix: { do: 'nudge', lane: s.lane, ms: -t.lean } })
    } else if (t.spread <= 30 && !t.spots.length) add('voice', 'good', say(`your timing is steady: a typical note lands within ${Math.max(5, t.spread + Math.abs(t.lean))} ms of ${target}.`))
    else if (t.spread > 45) add('voice', 'note', say(`your timing moves around by about ${t.spread} ms either side of ${target}. If that is how you feel it, leave it. If not, loop a part and stack a few takes.`))
    for (const x of t.spots.slice(0, 3)) {
      add('voice', 'fix', `${say(`about ${Math.abs(x.ms)} ms ${x.ms > 0 ? 'late' : 'early'} from ${placeName(p, x.from)}`)}${x.line ? `, on “${x.line}”` : ''}. Sing that bit again: select those bars on the Record tab and press Record.`, { at: x.from })
    }
  }
}

function mix(f: Facts, p: Project, add: Add) {
  const lane = f.singing[0]?.lane
  if (f.voice !== null) {
    const v = f.voice
    if (v < VOICE_LOW) add('mix', 'fix', `The vocal is ${db(v)} quieter than the band while you sing. In most released songs it is a little louder than the band.`, { fix: { do: 'voice', db: Math.min(6, VOICE_USUAL - v) } })
    else if (v > VOICE_HIGH) add('mix', 'fix', `The vocal is ${db(v)} louder than the band. That can feel pasted on top.`, { fix: { do: 'voice', db: Math.max(-6, VOICE_USUAL + 2 - v) } })
    else add('mix', 'good', `The vocal sits well: ${db(v)} ${v < 0 ? 'under' : 'over'} the band while you sing.`)
    const parts = f.sections.filter((s) => s.voice !== undefined)
    const low = parts.filter((s) => s.voice! < v - 3 && s.voice! < 0)
    if (low.length) {
      const [worst] = [...low].sort((a, b) => a.voice! - b.voice!)
      add('mix', 'fix', `The vocal gets lost in the ${list([...new Set(low.map((s) => s.name))])}: ${db(worst.voice!)} under the band there.`, { at: worst.from, fix: lane && parts.length > 1 ? { do: 'even', lane } : undefined })
    }
  }
  if (!f.mix) return
  const { loudness: l, balance: b, monoLoss } = f.mix
  if (l.integrated > -60) {
    const { target, ceiling } = p.master
    if (l.truePeak > ceiling + 0.3) add('mix', 'fix', `The loudest peak reaches ${l.truePeak.toFixed(1)} dB, past the ${ceiling} dB that stays clean once a store has compressed the file.`)
    if (Math.abs(l.integrated - target) <= 1) add('mix', 'good', `Loudness is ${l.integrated.toFixed(1)} LUFS, right where streaming services play songs.`)
    else add('mix', 'note', `Loudness is ${l.integrated.toFixed(1)} LUFS and your target is ${target}. ${l.integrated < target ? 'Spotify turns quiet songs up a little, but only as far as their peaks allow.' : 'Spotify turns louder songs down, so there is nothing to win by going higher.'}`)
  }
  if (b) {
    const bass = p.parts.find((x) => /bass/i.test(`${x.instrument} ${x.name}`) && !x.muted && !p.bandMuted) ?? p.lanes.find((x) => x.kind === 'music' && x.clips.length)
    const wide = 6
    const share = (v: number) => Math.max(-4, Math.min(4, -Math.round(v / 2)))
    if (Math.abs(b.low) > wide) add('mix', 'fix', b.low > 0 ? `There is ${db(b.low)} more low end against the middle than in a typical released song. It can sound boomy, and small speakers will struggle.` : `There is ${db(b.low)} less low end than in a typical released song, so it may sound thin.`, bass ? { fix: { do: 'tone', id: bass.id, band: 'low', db: share(b.low) } } : {})
    if (Math.abs(b.high) > wide) add('mix', 'note', b.high > 0 ? `There is ${db(b.high)} more top end than in a typical released song. Check that it isn't harsh on headphones.` : `There is ${db(b.high)} less top end than in a typical released song. If it isn't meant to sound dark, brighten the vocal or the drums.`, b.high < 0 && lane ? { fix: { do: 'tone', id: lane, band: 'high', db: 3 } } : {})
    if (Math.abs(b.low) <= wide && Math.abs(b.high) <= wide) add('mix', 'good', 'Low, middle and high are shared out much like in released songs.')
  }
  if (monoLoss > 4) add('mix', 'fix', `The mix loses ${db(monoLoss)} when both sides are played through one speaker, as on many phones. Something very wide is cancelling itself out.`)
}

function shape(f: Facts, p: Project, add: Add) {
  const s = f.shape
  const placed = layout(p)
  if (placed.length === 1 && s.seconds < 60) return add('shape', 'note', `This is one ${clock(s.seconds)} loop so far. Ask for a full song, or add sections on the Arrange tab, and there will be a shape to talk about.`)
  if (s.seconds < 100) add('shape', 'note', `It runs ${clock(s.seconds)}, which is short. Most songs on streaming last between 2:15 and 3:30.`)
  else if (s.seconds > 270) add('shape', 'note', `It runs ${clock(s.seconds)}. Most songs on streaming last between 2:15 and 3:30, so be sure it earns its length.`)
  else add('shape', 'good', `It runs ${clock(s.seconds)}, a comfortable length.`)

  const [first] = placed
  if (s.firstVoice !== null) {
    if (s.firstVoice > 18) {
      const step = stepSeconds(p.bpm)
      const spare = Math.floor((s.firstVoice - 10) / (step * 16))
      const intro = first.section.kind === 'intro' || first.to * step <= s.firstVoice + 1
      add('shape', 'fix', `Nobody sings until ${clock(s.firstVoice)}. Many listeners have skipped by then.`, { at: 0, ...(intro && spare > 0 ? { fix: { do: 'shorten', slot: first.slot.id, bars: Math.max(1, first.section.bars - spare) } } : {}) })
    } else add('shape', 'good', `The voice comes in at ${clock(s.firstVoice)}, soon enough to keep people listening.`)
  }
  if (s.firstChorus !== null && s.firstChorus > 60) add('shape', 'fix', `The first chorus only arrives at ${clock(s.firstChorus)}. Under a minute works better for most songs.`, { at: placed.find((l) => l.section.kind === 'chorus')!.from })
  if (s.firstChorus === null && placed.length > 2) add('shape', 'note', 'No part of the song is called a chorus. If one of them is, name it so, or ask for one.', { fix: { do: 'add', kind: 'chorus', after: placed[0].slot.id } })

  const of = (kind: string) => f.sections.filter((x) => p.sections.find((y) => y.id === x.section)?.kind === kind && x.loudness > -60)
  const [verses, choruses] = [of('verse'), of('chorus')]
  if (verses.length && choruses.length) {
    const avg = (x: typeof verses) => x.reduce((n, y) => n + y.loudness, 0) / x.length
    const lift = avg(choruses) - avg(verses)
    if (lift < 0.5) add('shape', 'fix', `The chorus is ${lift < -0.5 ? `${db(lift)} quieter than` : 'no louder than'} the verse, so it may not feel like it arrives.`, { at: choruses[0].from, fix: { do: 'rework', section: choruses[0].section, how: 'bigger' } })
    else add('shape', 'good', `The chorus lifts ${db(lift)} above the verse.`)
  }
  if (s.seconds > 120 && placed.length >= 5 && !p.sections.some((x) => ['bridge', 'break'].includes(x.kind))) {
    const last = placed.filter((l) => l.section.kind === 'chorus').at(-1)
    const i = last ? placed.indexOf(last) : placed.length
    add('shape', 'note', `${pct(s.repeats)} of the song is a part you have already heard, and nothing breaks the pattern. A bridge before the last chorus would.`, { fix: { do: 'add', kind: 'bridge', after: placed[Math.max(0, i - 1)].slot.id } })
  }
}

function words(f: Facts, p: Project, add: Add) {
  const w = f.words
  if (!w) return
  if (w.empty.length) add('words', 'note', `${list(w.empty)} ${w.empty.length === 1 ? 'has' : 'have'} no words yet.`)
  for (const u of w.uneven.slice(0, 3)) add('words', 'fix', `“${u.line}” has ${u.syllables} syllables where the first verse has ${u.expected} (“${u.like}”), so it won't sit on the same tune.`)
  if (w.often.length) add('words', 'note', `Outside the chorus, ${list(w.often.map((o) => `“${o.word}” comes up ${o.times} times`))}. Fine if you mean it.`)
  if (p.title !== 'Untitled' && !w.titleSung && w.lines >= 8) add('words', 'note', `Nobody sings “${p.title}”. People look a song up by the words they remember.`)
  const hook = p.lyrics.split('\n').some((l) => /^\[/.test(l) && kindOf(l) === 'chorus')
  if (w.lines >= 8 && !hook) add('words', 'note', 'The lyrics have no part marked [Chorus].')
}
