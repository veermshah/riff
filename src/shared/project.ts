// A whole song: named sections arranged on a timeline, the instruments that
// play them, and audio lanes (vocals, backing music) that run over the top.
//
// Each section stores its notes per instrument, and `loopOf()` hands one out
// in the loop shape from song.ts, so everything that edits a loop (piano roll,
// keyboard, composer) edits a section.

import { addCredits, writers, NO_AI, normalizeCredits, normalizeSource, type AiCredits, type AiSource } from './backing'
import { DEFAULT_MASTER, normalizeMaster, type MasterSettings } from './master'
import { normalizeStudy, type Study } from './study'
import { normalizeMix, type ChannelMix } from './mixer'
import { normalizeIdea, type SongIdea } from './planner'
import { normalizeRelease, type ReleaseInfo } from './release'
import { normalizeEdits, type TakeEdits } from './vocals/edits'
import { VOICE_PARTS, type VoicePart } from './vocals/parts'
import {
  STEPS_PER_BAR, VOICES, clamp, cleanNotes, newId, normalizeSong, normalizeTune, num, pitchToMidi, uniqueId,
  type Note, type Song, type Track, type TuneSettings, type VoiceId
} from './song'

export const SECTION_KINDS = ['intro', 'verse', 'pre-chorus', 'chorus', 'bridge', 'break', 'outro', 'other'] as const
export type SectionKind = (typeof SECTION_KINDS)[number]

export interface Section {
  id: string
  name: string
  kind: SectionKind
  /** 1 to 16 */
  bars: number
  /** Notes per instrument id. */
  notes: Record<string, Note[]>
}

/** One place on the timeline where a section plays. The same section can fill several. */
export interface Slot {
  id: string
  section: string
}

/** An instrument in the band; its notes live in the sections. */
export type Part = Omit<Track, 'notes'>

/** 'derived' is made out of the singer's own recording: a double or a harmony, no AI involved. */
export type TakeKind = 'recorded' | 'generated' | 'imported' | 'derived'

/** A stretch of a take, and where on the timeline it belongs. */
export interface Place {
  /** Timeline position in steps (may be fractional). */
  start: number
  /** Seconds into the take where the stretch begins. */
  offset: number
  /** Seconds. */
  length: number
}

/** A piece of recorded, sung or generated audio. The samples are stored separately under the same id. */
export interface Take {
  id: string
  name: string
  kind: TakeKind
  /** Timeline position (steps, may be fractional) where it begins. */
  start: number
  /** Seconds. */
  duration: number
  /** Where its pieces belong, once the sections it was sung over have been moved apart. */
  places?: Place[]
  tune: TuneSettings
  /** Changes made to single notes. */
  edits?: TakeEdits
  /** Generated vocals: which voice sang it. */
  voice?: VoiceId
  /** The AI model behind that voice; absent for Riff's own synthesizer. */
  singer?: 'kokoro'
  /** Derived takes: the recording it is made from, and how. */
  from?: { take: string; part: VoicePart }
  /** Set when an AI made this audio. */
  source?: AiSource
}

/** The part of a take you hear, and where. */
export interface Clip extends Place {
  id: string
  take: string
}

export interface Lane {
  id: string
  name: string
  kind: 'vocal' | 'music'
  /** 0..1 */
  volume: number
  muted: boolean
  takes: Take[]
  /** Never overlap; sorted by start. */
  clips: Clip[]
  mix?: Partial<ChannelMix>
  /** A double or harmony track: whatever is heard on that lane is heard here too, sung as this part. */
  follows?: { lane: string; part: VoicePart }
}

export interface Project {
  version: 2
  id: string
  title: string
  bpm: number
  key: string
  swing: number
  /** Whole-song lyrics with [Section] headers. */
  lyrics: string
  sections: Section[]
  slots: Slot[]
  parts: Part[]
  lanes: Lane[]
  /** Silence the instruments, for when a backing track plays instead. */
  bandMuted: boolean
  master: MasterSettings
  release: ReleaseInfo
  idea?: SongIdea
  /** What an AI helped write. */
  ai?: AiCredits
  /** What it should sound like, in words: for whoever writes next, and for the AI band. */
  sound?: string
  /** What was looked up about music the musician named. */
  study?: Study
  /** Earlier versions of rewritten parts, by part (versions.ts). */
  versions?: Record<string, PartVersions>
}

export interface PartVersions {
  /** Which of the list is in the song. Its own entry is only brought up to date when it is put away. */
  playing: number
  /** Notes by section. */
  list: { notes: Record<string, Note[]> }[]
}

export const MAX_VERSIONS = 5
/** It has to fit in the AI band's style field. */
export const MAX_SOUND = 400

export const MAX_BARS = 16
export const MAX_SECTIONS = 32
export const MAX_SLOTS = 80
export const MAX_PARTS = 16
export const MAX_LANES = 16
/** Ten minutes is the longest song the timeline holds. */
export const MAX_SECONDS = 600
// These limits are for making songs longer. A saved song that is already past
// one always opens whole: this is only here to stop a damaged file.
const MAX_LIST = 2000
/** Longest single recording or imported file (seconds). */
const MAX_TAKE = 4 * 3600

const KIND_WORDS: [RegExp, SectionKind][] = [
  [/pre[\s-]*(chorus|hook)|build|lift/i, 'pre-chorus'],
  [/chorus|hook|drop|refrain/i, 'chorus'],
  [/verse/i, 'verse'],
  [/intro/i, 'intro'],
  [/bridge|middle/i, 'bridge'],
  [/break|solo|instrumental|interlude/i, 'break'],
  [/outro|ending|coda/i, 'outro']
]

/** "Verse 2" -> verse, "Final Chorus" -> chorus. */
export const kindOf = (name: string): SectionKind => KIND_WORDS.find(([re]) => re.test(name))?.[1] ?? 'other'

export const stepSeconds = (bpm: number) => 60 / bpm / 4

export function newSection(name: string, bars: number, notes: Section['notes'] = {}): Section {
  return { id: `s${newId().slice(1)}`, name, kind: kindOf(name), bars, notes }
}

export const newSlot = (section: string): Slot => ({ id: `p${newId().slice(1)}`, section })

export function emptyProject(): Project {
  const s = newSection('Verse', 4)
  return {
    version: 2, id: uniqueId('song'), title: 'Untitled', bpm: 100, key: 'C minor', swing: 0, lyrics: '',
    sections: [s], slots: [newSlot(s.id)], parts: [], lanes: [], bandMuted: false, master: DEFAULT_MASTER, release: normalizeRelease(null), ai: NO_AI
  }
}

/** Nothing worth keeping yet: no notes, words or audio. */
export const isBlank = (p: Project) =>
  !p.parts.length && !p.lanes.length && !p.lyrics.trim() && p.sections.every((s) => Object.values(s.notes).every((n) => !n.length))

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

export interface Placed {
  slot: Slot
  section: Section
  /** Steps, `to` exclusive. */
  from: number
  to: number
}

/** Every slot with its section and where it sits, in order. */
export function layout(p: Pick<Project, 'sections' | 'slots'>): Placed[] {
  const byId = new Map(p.sections.map((s) => [s.id, s]))
  let at = 0
  return p.slots.flatMap((slot) => {
    const section = byId.get(slot.section)
    if (!section) return []
    const from = at
    at += section.bars * STEPS_PER_BAR
    return [{ slot, section, from, to: at }]
  })
}

export const totalSteps = (p: Pick<Project, 'sections' | 'slots'>) => layout(p).at(-1)?.to ?? 0
export const songSeconds = (p: Project) => totalSteps(p) * stepSeconds(p.bpm)

/** Whether so many more bars still fit in the longest song Riff makes. */
export const hasRoom = (p: Project, bars: number) =>
  p.slots.length < MAX_SLOTS && p.sections.length < MAX_SECTIONS && songSeconds(p) + bars * STEPS_PER_BAR * stepSeconds(p.bpm) <= MAX_SECONDS + 0.01

/** The slot sounding at a step. */
export const slotAt = (p: Project, step: number) => layout(p).find((l) => step >= l.from && step < l.to)

/** One section as a loop. */
export function loopOf(p: Project, sectionId: string): Song {
  const s = p.sections.find((x) => x.id === sectionId) ?? p.sections[0]
  return {
    title: p.title, bpm: p.bpm, key: p.key, swing: p.swing, lyrics: p.lyrics, vocals: [],
    bars: s?.bars ?? 1,
    tracks: p.parts.map((part) => ({ ...part, notes: s?.notes[part.id] ?? [] }))
  }
}

/** The whole arrangement laid out as one long loop, for playback, MIDI and melodies. */
export function flatten(p: Project): Song {
  const placed = layout(p)
  return {
    title: p.title, bpm: p.bpm, key: p.key, swing: p.swing, lyrics: p.lyrics, vocals: [],
    bars: totalSteps(p) / STEPS_PER_BAR,
    tracks: p.parts.map((part) => ({
      ...part,
      notes: placed.flatMap(({ section, from }) => (section.notes[part.id] ?? []).map((n) => ({ ...n, start: n.start + from })))
    }))
  }
}

/**
 * Put an edited loop back into its section. `drop` says what a missing track
 * means: 'everywhere' when the musician deleted the instrument, 'here' when it
 * just doesn't play in this section.
 */
export function applyLoop(p: Project, sectionId: string, loop: Song, drop: 'everywhere' | 'here' = 'everywhere'): Project {
  const given = new Map(loop.tracks.map((t) => [t.id, t]))
  const info = ({ notes: _n, ...part }: Track): Part => part
  const kept = p.parts.filter((part) => given.has(part.id) || drop === 'here')
  const known = new Set(kept.map((x) => x.id))
  const parts = [...kept.map((part) => (given.has(part.id) ? info(given.get(part.id)!) : part)), ...loop.tracks.filter((t) => !known.has(t.id)).map(info)]
  // Loops list their instruments in the order the musician sees them.
  if (drop === 'everywhere') parts.sort((a, b) => loop.tracks.findIndex((t) => t.id === a.id) - loop.tracks.findIndex((t) => t.id === b.id))
  const live = new Set(parts.map((x) => x.id))
  const changed = new Set(parts.filter((x) => p.parts.find((o) => o.id === x.id)?.instrument !== x.instrument).map((x) => x.id))
  const sections = p.sections.map((s) => {
    const steps = (s.id === sectionId ? loop.bars : s.bars) * STEPS_PER_BAR
    const notes: Section['notes'] = {}
    for (const part of parts) {
      const list = s.id === sectionId ? (given.get(part.id)?.notes ?? []) : (s.notes[part.id] ?? [])
      if (!live.has(part.id) || !list.length) continue
      // Drum hits and pitches don't translate, so a changed instrument is checked everywhere.
      notes[part.id] = changed.has(part.id) ? cleanNotes(list, part.instrument, steps) : list
    }
    return s.id === sectionId ? { ...s, bars: loop.bars, notes } : { ...s, notes }
  })
  const next = { ...p, title: loop.title, bpm: loop.bpm, key: loop.key, swing: loop.swing, lyrics: loop.lyrics, parts }
  return relayout(next, { sections })
}

/** Instruments with nothing to play anywhere, left over after a rewrite. */
export function dropSilentParts(p: Project, keep: string[] = []): Project {
  const heard = new Set(p.sections.flatMap((s) => Object.entries(s.notes).filter(([, n]) => n.length).map(([id]) => id)))
  const parts = p.parts.filter((x) => heard.has(x.id) || x.locked || keep.includes(x.id))
  return parts.length === p.parts.length ? p : { ...p, parts }
}

// ---------------------------------------------------------------------------
// Arrangement edits. Vocals and backing music follow the sections they were
// recorded over, so every change goes through relayout().
// ---------------------------------------------------------------------------

export function relayout(p: Project, change: Partial<Pick<Project, 'sections' | 'slots'>>): Project {
  const before = layout(p)
  const slots = change.slots ?? p.slots
  const used = new Set(slots.map((s) => s.section))
  const sections = (change.sections ?? p.sections).filter((s) => used.has(s.id))
  const next = { ...p, slots, sections }
  const after = layout(next)
  const same = before.length === after.length && before.every((b, i) => b.slot.id === after[i].slot.id && b.to === after[i].to)
  if (same) return next
  return { ...next, lanes: p.lanes.map((lane) => rippleLane(lane, before, after, stepSeconds(p.bpm))) }
}

/** Where a take's pieces belong now. */
export const placesOf = (t: Take): Place[] => t.places ?? [{ start: t.start, offset: 0, length: t.duration }]

function rippleLane(lane: Lane, before: Placed[], after: Placed[], stepSec: number): Lane {
  const ripple = (clips: Clip[]) => rippleClips(clips, before, after, stepSec, lane.kind === 'music')
  const takes = lane.takes.map((take) => {
    const { places: _old, ...whole } = take
    const places = ripple(placesOf(take).map((x) => ({ ...x, id: take.id, take: take.id }))).map(({ start, offset, length }) => ({ start, offset, length }))
    // A take whose sections are all gone goes back to where it was.
    if (!places.length) return whole
    const [one] = places
    return places.length === 1 && one.offset < 1e-6 && one.length > take.duration - 1e-3 ? { ...whole, start: one.start } : { ...whole, places }
  })
  return { ...lane, takes, clips: ripple(lane.clips) }
}

/** Seconds of a take that may lap over into a neighbouring section. */
const BREATH = 0.75

function rippleClips(clips: Clip[], before: Placed[], after: Placed[], stepSec: number, music: boolean): Clip[] {
  const last = before[before.length - 1]
  const old = new Set(before.map((b) => b.slot.id))
  const place = new Map(after.map((a, i) => [a.slot.id, { a, next: after[i + 1] }]))
  const home = place.get(last.slot.id)
  // Audio running on past the end of the song belongs to its last section, and
  // keeps running over new ones added after it. Behind a section it was never
  // meant for it stops, but a backing track still goes on at the new end.
  const runsOn = !!home && !(home.next && old.has(home.next.slot.id))
  const out: Clip[] = []
  for (const clip of clips) {
    const end = clip.start + clip.length / stepSec
    const put = (from: number, until: number, start: number) => {
      if (until - from <= 1e-6) return
      out.push({ ...clip, id: from === clip.start ? clip.id : `c${newId().slice(1)}`, start, offset: clip.offset + (from - clip.start) * stepSec, length: (until - from) * stepSec })
    }
    const pieces: { b: Placed; from: number; until: number }[] = []
    for (const b of before) {
      const a = place.get(b.slot.id)?.a
      const from = Math.max(clip.start, b.from)
      const open = b === last && (runsOn || (!music && (end - b.to) * stepSec < BREATH))
      const until = Math.min(end, open ? Infinity : b.to, open || !a ? Infinity : b.from + a.to - a.from)
      if (until - from > 1e-6) pieces.push({ b, from, until })
    }
    // A pickup or a tail that only just reaches into the next section stays with its phrase.
    const touch = (x: number, y: number) => Math.abs(x - y) < 1e-6
    const [p0, p1] = pieces
    if (!music && p1 && (p0.until - p0.from) * stepSec < BREATH && touch(p0.until, p1.from)) {
      p1.from = p0.from
      pieces.shift()
    }
    const [y, z] = pieces.slice(-2)
    if (!music && z && (z.until - z.from) * stepSec < BREATH && touch(y.until, z.from)) {
      y.until = z.until
      pieces.pop()
    }
    for (const { b, from, until } of pieces) {
      const a = place.get(b.slot.id)?.a
      if (!a) continue
      const early = Math.max(0, b.from - from - a.from)
      put(from + early, until, a.from + (from + early - b.from))
    }
    if (music && !runsOn) {
      const from = Math.max(clip.start, last.to)
      put(from, end, after[after.length - 1].to + (from - last.to))
    }
  }
  // Audio that runs on makes way for what is already there.
  out.sort((x, y) => x.start - y.start)
  return joinClips(out.map((c, i) => {
    const next = out[i + 1]
    return next && next.start < c.start + c.length / stepSec - 1e-6 ? { ...c, length: (next.start - c.start) * stepSec } : c
  }), stepSec)
}

/** Sort clips and join neighbours that are really one continuous stretch of a take. */
export function joinClips(clips: Clip[], stepSec: number): Clip[] {
  const sorted = [...clips].filter((c) => c.length > 0.001).sort((a, b) => a.start - b.start)
  const out: Clip[] = []
  for (const c of sorted) {
    const p = out.at(-1)
    if (p && p.take === c.take && Math.abs(p.start + p.length / stepSec - c.start) < 1e-3 && Math.abs(p.offset + p.length - c.offset) < 1e-3) {
      p.length += c.length
    } else out.push({ ...c })
  }
  return out
}

const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
export const find = <T extends { id: string }>(list: T[], id: string) => list.find((x) => x.id === id)

/**
 * A finished rewrite, put into the song as it is by then. `given` is what the
 * AI was working from: anything the musician has changed since then is newer
 * than the rewrite, so it stays.
 */
export function adoptRewrite(p: Project, written: Project, given: Project = p): Project {
  const pick = <K extends 'title' | 'bpm' | 'key' | 'swing'>(k: K): Project[K] => (sameValue(p[k], given[k]) ? written[k] : p[k])
  const touched = (id: string) => p.sections.some((s) => !sameValue(s.notes[id], find(given.sections, s.id)?.notes[id]))

  const parts = written.parts.flatMap((w): Part[] => {
    const was = find(given.parts, w.id)
    const now = find(p.parts, w.id)
    if (!was) return [w]
    if (!now) return []
    const changes = Object.entries(now).filter(([k, v]) => !sameValue(v, was[k as keyof Part]))
    return [{ ...w, ...Object.fromEntries(changes) }]
  })
  for (const now of p.parts) {
    if (!find(parts, now.id) && (!find(given.parts, now.id) || touched(now.id))) parts.push(now)
  }
  // With too many instruments, the musician's own come first.
  while (parts.length > MAX_PARTS) {
    const extra = parts.filter((x) => !find(p.parts, x.id)).at(-1)
    if (!extra) break
    parts.splice(parts.indexOf(extra), 1)
  }

  const sections = written.sections.map((w): Section => {
    const was = find(given.sections, w.id)
    const now = find(p.sections, w.id)
    const notes: Section['notes'] = {}
    for (const part of parts) {
      const mine = was && now && !sameValue(now.notes[part.id], was.notes[part.id])
      const list = mine ? cleanNotes(now.notes[part.id] ?? [], part.instrument, w.bars * STEPS_PER_BAR) : (w.notes[part.id] ?? [])
      if (list.length) notes[part.id] = list
    }
    return { ...w, name: was && now && now.name !== was.name ? now.name : w.name, notes }
  })
  // Sections added or split off meanwhile keep their place.
  const slots = [...written.slots]
  p.slots.forEach((slot, i) => {
    const was = find(given.slots, slot.id)
    if (was?.section === slot.section) return
    const at = slots.findIndex((s) => s.id === (was ? slot.id : p.slots[i - 1]?.id))
    if (was && at < 0) return
    if (was) slots[at] = slot
    else slots.splice(i === 0 ? 0 : at < 0 ? slots.length : at + 1, 0, slot)
    const own = find(p.sections, slot.section)
    if (own && !find(sections, own.id)) sections.push(own)
  })

  const placed = relayout(p, { sections, slots })
  // Singing can't follow a new tempo or key.
  const sung = p.lanes.some((l) => l.clips.length)
  const sound = p.sound === given.sound ? written.sound : p.sound
  const study = p.study === given.study || sameValue(p.study, given.study) ? written.study : p.study
  const versions = Object.fromEntries(Object.entries({ ...p.versions, ...written.versions }).filter(([id]) => find(parts, id)))
  return {
    ...placed, parts, ...(sound ? { sound } : {}), ...(study ? { study } : {}), ...(Object.keys(versions).length ? { versions } : {}), title: pick('title'), swing: pick('swing'), bpm: sung ? p.bpm : pick('bpm'), key: sung ? p.key : pick('key'),
    ...(written.ai?.notes ? { ai: addCredits(p.ai, 'notes', writers(written.ai)) } : {})
  }
}

export const addSection = (p: Project, section: Section, at = p.slots.length): Project =>
  relayout(p, { sections: [...p.sections, section], slots: [...p.slots.slice(0, at), newSlot(section.id), ...p.slots.slice(at)] })

/** Play a section again right after this slot. Both places stay in step when it is edited. */
export function repeatSlot(p: Project, slotId: string): Project {
  const i = p.slots.findIndex((s) => s.id === slotId)
  if (i < 0) return p
  return relayout(p, { slots: [...p.slots.slice(0, i + 1), newSlot(p.slots[i].section), ...p.slots.slice(i + 1)] })
}

/** Give a slot its own copy of its section, so it can change without the others. */
export function splitSlot(p: Project, slotId: string): Project {
  const slot = p.slots.find((s) => s.id === slotId)
  const section = slot && p.sections.find((s) => s.id === slot.section)
  if (!slot || !section || p.slots.filter((s) => s.section === section.id).length < 2) return p
  const copy: Section = {
    ...section,
    id: `s${newId().slice(1)}`,
    name: nextName(section.name, p.sections.map((s) => s.name)),
    notes: Object.fromEntries(Object.entries(section.notes).map(([id, n]) => [id, n.map((x) => ({ ...x }))]))
  }
  return relayout(p, { sections: [...p.sections, copy], slots: p.slots.map((s) => (s.id === slotId ? { ...s, section: copy.id } : s)) })
}

export function removeSlot(p: Project, slotId: string): Project {
  if (p.slots.length < 2) return p
  return relayout(p, { slots: p.slots.filter((s) => s.id !== slotId) })
}

export function moveSlot(p: Project, slotId: string, to: number): Project {
  const from = p.slots.findIndex((s) => s.id === slotId)
  if (from < 0) return p
  const slots = [...p.slots]
  const [slot] = slots.splice(from, 1)
  slots.splice(clamp(to, 0, slots.length), 0, slot)
  return relayout(p, { slots })
}

export function updateSection(p: Project, id: string, patch: Partial<Pick<Section, 'name' | 'kind' | 'bars'>>): Project {
  const sections = p.sections.map((s) => {
    if (s.id !== id) return s
    const bars = clamp(Math.round(patch.bars ?? s.bars), 1, MAX_BARS)
    const steps = bars * STEPS_PER_BAR
    const notes = bars >= s.bars ? s.notes : Object.fromEntries(
      Object.entries(s.notes).map(([k, n]) => [k, n.filter((x) => x.start < steps).map((x) => ({ ...x, length: Math.min(x.length, steps - x.start) }))])
    )
    return { ...s, ...patch, bars, notes }
  })
  return relayout(p, { sections })
}

/** "Verse" -> "Verse 2", "Chorus 2" -> "Chorus 3", skipping names in use. */
export function nextName(name: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()))
  const m = /^(.*?)\s*(\d+)?$/.exec(name.trim())!
  for (let n = m[2] ? +m[2] + 1 : 2; ; n++) {
    const candidate = `${m[1]} ${n}`.trim()
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

// ---------------------------------------------------------------------------
// Audio lanes
// ---------------------------------------------------------------------------

/** Clear a stretch of the timeline (steps), trimming clips that reach into it. */
export function cutClips(clips: Clip[], from: number, to: number, stepSec: number): Clip[] {
  return clips.flatMap((c) => {
    const end = c.start + c.length / stepSec
    if (end <= from + 1e-6 || c.start >= to - 1e-6) return [c]
    const out: Clip[] = []
    if (c.start < from) out.push({ ...c, length: (from - c.start) * stepSec })
    if (end > to) out.push({ ...c, id: c.start < from ? `c${newId().slice(1)}` : c.id, start: to, offset: c.offset + (to - c.start) * stepSec, length: (end - to) * stepSec })
    return out
  })
}

/** Make a take the one you hear between two steps, as far as it reaches, wherever its sections are now. */
export function hearTake(lane: Lane, takeId: string, from: number, to: number, stepSec: number): Lane {
  const take = lane.takes.find((t) => t.id === takeId)
  if (!take) return lane
  let clips = lane.clips
  for (const x of placesOf(take)) {
    const a = Math.max(from, x.start)
    const b = Math.min(to, x.start + x.length / stepSec)
    if (b - a <= 1e-6) continue
    const clip: Clip = { id: `c${newId().slice(1)}`, take: take.id, start: a, offset: x.offset + (a - x.start) * stepSec, length: (b - a) * stepSec }
    clips = joinClips([...cutClips(clips, a, b, stepSec), clip], stepSec)
  }
  return clips === lane.clips ? lane : { ...lane, clips }
}

/**
 * Move a take a little against the song: `seconds` later, or earlier when below
 * zero. Joins with other takes stay where they are; only the singing slides.
 */
export function slipTake(lane: Lane, takeId: string, seconds: number, stepSec: number): Lane {
  const take = lane.takes.find((t) => t.id === takeId)
  if (!take) return lane
  const by = seconds / stepSec
  const places = placesOf(take).map((x) => {
    // Nothing sounds before the song does.
    const at = Math.abs(x.start + by) < 1e-9 ? 0 : x.start + by
    const early = Math.max(0, -at)
    return { start: at + early, offset: x.offset + early * stepSec, length: Math.max(0, x.length - early * stepSec) }
  })
  const whole = places.length === 1 && places[0].offset === 0 && places[0].length === take.duration
  const { places: _, ...rest } = take
  const moved: Take = whole ? { ...rest, start: places[0].start } : { ...rest, places }

  const sorted = [...lane.clips].sort((a, b) => a.start - b.start)
  const clips = sorted.map((c, i) => {
    if (c.take !== takeId) return c
    const end = c.start + c.length / stepSec
    const before = sorted[i - 1]
    const after = sorted[i + 1]
    // An end where the recording itself ends moves along, as far as there is room.
    const opens = c.offset < 1e-6
    const closes = c.offset + c.length > take.duration - 1e-6
    const from = opens ? Math.max(c.start + by, before ? before.start + before.length / stepSec : 0) : c.start
    const to = closes ? Math.min(end + by, after ? after.start : Infinity) : end
    // What was heard at c.start is now heard at c.start + by.
    const at = c.offset + (from - c.start - by) * stepSec
    const offset = Math.abs(at) < 1e-9 ? 0 : at
    const early = Math.max(0, -offset)
    const length = Math.min((to - from) * stepSec, take.duration - offset) - early
    return { ...c, start: from + early / stepSec, offset: offset + early, length }
  })
  return { ...lane, takes: lane.takes.map((t) => (t.id === takeId ? moved : t)), clips: clips.filter((c) => c.length > 0.001) }
}

export function newLane(name: string, kind: Lane['kind']): Lane {
  return { id: `l${newId().slice(1)}`, name, kind, volume: kind === 'vocal' ? 0.9 : 0.8, muted: false, takes: [], clips: [] }
}

export function deleteTake(lane: Lane, takeId: string): Lane {
  return { ...lane, takes: lane.takes.filter((t) => t.id !== takeId), clips: lane.clips.filter((c) => c.take !== takeId) }
}

/** A melody note as heard over a take, timed in seconds from the start of the take. */
export interface GuideNote {
  midi: number
  from: number
  to: number
}

/**
 * The melody lined up with a take. Where clips have moved with their section
 * they decide what the singer was singing; elsewhere the take's own places do.
 */
export function guideFor(p: Project, take: Take, melody: Note[], clips: Clip[]): GuideNote[] {
  const stepSec = stepSeconds(p.bpm)
  const mine = clips.filter((c) => c.take === take.id)
  const out: GuideNote[] = []
  const add = (offset: number, length: number, start: number) => {
    for (const n of melody) {
      const midi = pitchToMidi(n.pitch)
      if (midi === null) continue
      const from = offset + (n.start - start) * stepSec
      const to = from + n.length * stepSec
      if (to <= offset || from >= offset + length) continue
      out.push({ midi, from: Math.max(from, offset), to: Math.min(to, offset + length) })
    }
  }
  for (const x of mine.length ? mine : placesOf(take)) add(x.offset, x.length, x.start)
  return out.sort((a, b) => a.from - b.from)
}

// ---------------------------------------------------------------------------
// Loading: anything from a file, the library, an account or a model goes
// through here. Loops saved by older versions become one-section songs.
// ---------------------------------------------------------------------------

const str = (v: unknown, fallback: string, max: number) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : fallback)
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])

function normalizePlace(raw: Record<string, unknown>, duration: number): Place {
  const offset = clamp(num(raw.offset, 0), 0, duration)
  return { start: clamp(num(raw.start, 0), 0, 1e5), offset, length: clamp(num(raw.length, 0), 0, duration - offset) }
}

function normalizePart<K extends 'take' | 'lane'>(raw: unknown, key: K): (Record<K, string> & { part: VoicePart }) | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  const part = VOICE_PARTS.find((x) => x === r.part)
  return part && typeof r[key] === 'string' ? ({ [key]: (r[key] as string).slice(0, 60), part } as Record<K, string> & { part: VoicePart }) : undefined
}

function normalizeLane(raw: Record<string, unknown>): Lane {
  const seen = new Set<string>()
  const takes: Take[] = list(raw.takes).slice(0, MAX_LIST).flatMap((t) => {
    if (typeof t.id !== 'string' || !t.id || seen.has(t.id)) return []
    seen.add(t.id)
    const voice = (VOICES as readonly string[]).includes(t.voice as string) ? (t.voice as VoiceId) : undefined
    const source = normalizeSource(t.source)
    const edits = normalizeEdits(t.edits)
    const from = normalizePart(t.from, 'take')
    const kind: TakeKind = t.kind === 'generated' || t.kind === 'imported' ? t.kind : t.kind === 'derived' && from ? 'derived' : 'recorded'
    const duration = clamp(num(t.duration, 0), 0, MAX_TAKE)
    const places = list(t.places).slice(0, MAX_LIST).map((x) => normalizePlace(x, duration)).filter((x) => x.length > 0)
    return [{
      id: t.id.slice(0, 60), name: str(t.name, 'Take', 60), kind, start: clamp(num(t.start, 0), 0, 1e5), duration, ...(places.length ? { places } : {}),
      tune: normalizeTune(t.tune), ...(edits ? { edits } : {}), ...(voice ? { voice } : {}), ...(kind === 'generated' && t.singer === 'kokoro' ? { singer: 'kokoro' as const } : {}), ...(source ? { source } : {}), ...(kind === 'derived' ? { from } : {})
    }]
  })
  const byId = new Map(takes.map((t) => [t.id, t]))
  const clips: Clip[] = list(raw.clips).slice(0, MAX_LIST * 5).flatMap((c) => {
    const take = byId.get(c.take as string)
    if (!take) return []
    const place = normalizePlace(c, take.duration)
    return place.length > 0 ? [{ id: str(c.id, `c${newId().slice(1)}`, 60), take: take.id, ...place }] : []
  })
  const mix = normalizeMix(raw.mix)
  const follows = normalizePart(raw.follows, 'lane')
  return {
    id: str(raw.id, `l${newId().slice(1)}`, 60),
    name: str(raw.name, 'Vocal', 40),
    kind: raw.kind === 'music' ? 'music' : 'vocal',
    volume: clamp(num(raw.volume, 0.9), 0, 1),
    muted: raw.muted === true,
    takes,
    clips: clips.sort((a, b) => a.start - b.start),
    ...(mix ? { mix } : {}),
    ...(follows ? { follows } : {})
  }
}

/** A loop from before songs had sections: one section, one vocal lane per take. */
export function fromLoop(raw: unknown, name = 'Loop'): Project {
  const loop = normalizeSong(raw)
  const section = newSection(name, loop.bars, Object.fromEntries(loop.tracks.filter((t) => t.notes.length).map((t) => [t.id, t.notes])))
  const stepSec = stepSeconds(loop.bpm)
  const end = loop.bars * STEPS_PER_BAR
  const rawId = (raw as { id?: unknown } | null)?.id
  return {
    version: 2, id: str(rawId, uniqueId('song'), 60), title: loop.title, bpm: loop.bpm, key: loop.key, swing: loop.swing, lyrics: loop.lyrics,
    sections: [section], slots: [newSlot(section.id)],
    parts: loop.tracks.map(({ notes: _n, ...part }) => part),
    lanes: loop.vocals.map((v) => {
      const take: Take = { id: v.id, name: v.name, kind: v.kind, start: v.start, duration: v.duration, tune: v.tune, ...(v.voice ? { voice: v.voice } : {}) }
      const length = Math.min(v.duration, (end - v.start) * stepSec)
      return {
        id: `l${v.id}`, name: v.name, kind: 'vocal' as const, volume: v.volume, muted: v.muted, takes: [take],
        clips: length > 0 ? [{ id: `c${v.id}`, take: v.id, start: v.start, offset: 0, length }] : []
      }
    }),
    bandMuted: false, master: DEFAULT_MASTER, release: normalizeRelease(null)
  }
}

export function normalizeProject(raw: unknown): Project {
  const r = (raw ?? {}) as Record<string, unknown>
  if (!Array.isArray(r.sections)) return fromLoop(raw)
  const base = normalizeSong({ title: r.title, bpm: r.bpm, key: r.key, swing: r.swing, lyrics: r.lyrics, bars: 1, tracks: [] })

  /** Part ids as saved, to find their notes by. */
  const savedAs = new Map<string, string>()
  const parts: Part[] = list(r.parts).slice(0, MAX_PARTS).flatMap((x) => {
    const [{ notes: _n, ...t }] = normalizeSong({ tracks: [{ ...x, notes: [] }] }).tracks
    // Notes are looked up by part id, so an id must not be something every object already has.
    const part = t.id in {} ? { ...t, id: newId() } : t
    if (savedAs.has(part.id)) return []
    savedAs.set(part.id, t.id)
    return [part]
  })

  const sectionIds = new Set<string>()
  let sections: Section[] = list(r.sections).slice(0, MAX_LIST).flatMap((s) => {
    const id = str(s.id, `s${newId().slice(1)}`, 60)
    if (sectionIds.has(id)) return []
    sectionIds.add(id)
    const name = str(s.name, 'Section', 40)
    const bars = clamp(Math.round(num(s.bars, 4)), 1, MAX_BARS)
    const rawNotes = (s.notes && typeof s.notes === 'object' ? s.notes : {}) as Record<string, unknown>
    const notes: Section['notes'] = {}
    for (const part of parts) {
      const id = savedAs.get(part.id)!
      const clean = cleanNotes(Object.hasOwn(rawNotes, id) ? rawNotes[id] : [], part.instrument, bars * STEPS_PER_BAR)
      if (clean.length) notes[part.id] = clean
    }
    return [{ id, name, kind: (SECTION_KINDS as readonly string[]).includes(s.kind as string) ? (s.kind as SectionKind) : kindOf(name), bars, notes }]
  })
  if (!sections.length) sections = [newSection('Verse', 4)]

  const slotIds = new Set<string>()
  let slots: Slot[] = list(r.slots).slice(0, MAX_LIST).flatMap((s) => {
    if (typeof s.section !== 'string' || !sections.some((x) => x.id === s.section)) return []
    let id = str(s.id, `p${newId().slice(1)}`, 60)
    if (slotIds.has(id)) id = `p${newId().slice(1)}`
    slotIds.add(id)
    return [{ id, section: s.section }]
  })
  if (!slots.length) slots = sections.map((s) => newSlot(s.id))
  sections = sections.filter((s) => slots.some((x) => x.section === s.id))

  const idea = normalizeIdea(r.idea)
  const ai = normalizeCredits(r.ai)
  const sound = typeof r.sound === 'string' ? r.sound.replace(/\s+/g, ' ').trim().slice(0, MAX_SOUND) : ''
  const study = normalizeStudy(r.study)
  const rawVersions = (r.versions && typeof r.versions === 'object' ? r.versions : {}) as Record<string, unknown>
  const versions = Object.fromEntries(parts.flatMap((part): [string, PartVersions][] => {
    const id = savedAs.get(part.id)!
    const v = Object.hasOwn(rawVersions, id) ? (rawVersions[id] as Record<string, unknown> | null) : null
    const all = list(v?.list).slice(0, MAX_VERSIONS)
    if (all.length < 2) return []
    return [[part.id, {
      playing: clamp(Math.round(num(v!.playing, 0)), 0, all.length - 1),
      list: all.map((x) => ({
        notes: Object.fromEntries(sections.flatMap((s) => {
          const saved = (x.notes && typeof x.notes === 'object' ? x.notes : {}) as Record<string, unknown>
          const clean = cleanNotes(Object.hasOwn(saved, s.id) ? saved[s.id] : [], part.instrument, s.bars * STEPS_PER_BAR)
          return clean.length ? [[s.id, clean]] : []
        }))
      }))
    }]]
  }))
  const laneIds = new Set<string>()
  const lanes = list(r.lanes).slice(0, MAX_LIST).map(normalizeLane).filter((l) => !laneIds.has(l.id) && laneIds.add(l.id))
  return {
    version: 2, id: str(r.id, uniqueId('song'), 60), title: base.title, bpm: base.bpm, key: base.key, swing: base.swing, lyrics: base.lyrics,
    sections, slots, parts, lanes, bandMuted: r.bandMuted === true,
    master: normalizeMaster(r.master), release: normalizeRelease(r.release), ...(idea ? { idea } : {}), ...(ai ? { ai } : {}),
    ...(sound ? { sound } : {}), ...(study ? { study } : {}), ...(Object.keys(versions).length ? { versions } : {})
  }
}

/** The same song under new ids, so opening a copy never overwrites the original or its recordings. */
export function cloneProject(p: Project): { project: Project; takes: Map<string, string> } {
  const takes = new Map(audioIds(p).map((id) => [id, newTakeId()]))
  const project: Project = {
    ...p,
    id: uniqueId('song'),
    lanes: p.lanes.map((l) => ({
      ...l,
      takes: l.takes.map((t) => ({ ...t, id: takes.get(t.id)!, ...(t.from ? { from: { ...t.from, take: takes.get(t.from.take) ?? t.from.take } } : {}) })),
      clips: l.clips.map((c) => ({ ...c, take: takes.get(c.take)! }))
    }))
  }
  return { project, takes }
}

/** Take ids start with when they were made, so tidying up can leave fresh recordings alone. */
export const newTakeId = () => `v${Date.now().toString(36)}-${uniqueId().slice(0, 10)}`
export const takeTime = (id: string) => (/^v[0-9a-z]{8,9}-/.test(id) ? parseInt(id.slice(1, id.indexOf('-')), 36) : 0)

/** Every take whose audio this song needs. */
export const audioIds = (p: Project) => p.lanes.flatMap((l) => l.takes.map((t) => t.id))
