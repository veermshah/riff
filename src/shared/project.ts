// A whole song: named sections arranged on a timeline, the instruments that
// play them, and audio lanes (vocals, backing music) that run over the top.
//
// Each section stores its notes per instrument, and `loopOf()` hands one out
// in the loop shape from song.ts, so everything that edits a loop (piano roll,
// keyboard, composer) edits a section.

import { NO_AI, normalizeCredits, normalizeSource, type AiCredits, type AiSource } from './backing'
import { DEFAULT_MASTER, normalizeMaster, type MasterSettings } from './master'
import { normalizeMix, type ChannelMix } from './mixer'
import { normalizeIdea, type SongIdea } from './planner'
import { normalizeRelease, type ReleaseInfo } from './release'
import {
  DEFAULT_TUNE, STEPS_PER_BAR, VOICES, clamp, cleanNotes, newId, normalizeSong, num, pitchToMidi, uniqueId,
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

export type TakeKind = 'recorded' | 'generated' | 'imported'

/** A piece of recorded, sung or generated audio. The samples are stored separately under the same id. */
export interface Take {
  id: string
  name: string
  kind: TakeKind
  /** Timeline position (steps, may be fractional) where it was recorded. */
  start: number
  /** Seconds. */
  duration: number
  tune: TuneSettings
  /** Generated vocals: which voice sang it. */
  voice?: VoiceId
  /** Set when an AI made this audio. */
  source?: AiSource
}

/** The part of a take you hear, and where. */
export interface Clip {
  id: string
  take: string
  /** Timeline position in steps (may be fractional). */
  start: number
  /** Seconds into the take where the clip begins. */
  offset: number
  /** Seconds. */
  length: number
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
}

export const MAX_BARS = 16
const MAX_SECTIONS = 32
const MAX_SLOTS = 80
export const MAX_PARTS = 16
const MAX_LANES = 16
/** Ten minutes is the longest song the timeline holds. */
export const MAX_SECONDS = 600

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
  return { ...next, lanes: p.lanes.map((lane) => ({ ...lane, clips: rippleClips(lane.clips, before, after, stepSeconds(p.bpm)) })) }
}

function rippleClips(clips: Clip[], before: Placed[], after: Placed[], stepSec: number): Clip[] {
  const out: Clip[] = []
  for (const clip of clips) {
    const end = clip.start + clip.length / stepSec
    before.forEach((b, i) => {
      // Audio ringing past the end of the song belongs to the last section.
      const to = i === before.length - 1 ? Infinity : b.to
      const from = Math.max(clip.start, b.from)
      const until = Math.min(end, to)
      if (until - from <= 1e-6) return
      const j = after.findIndex((a) => a.slot.id === b.slot.id)
      if (j < 0) return
      const a = after[j]
      const start = a.from + (from - b.from)
      const stop = Math.min(start + (until - from), j === after.length - 1 ? Infinity : a.to)
      if (stop - start <= 1e-6) return
      out.push({ ...clip, id: from === clip.start ? clip.id : `c${newId().slice(1)}`, start, offset: clip.offset + (from - clip.start) * stepSec, length: (stop - start) * stepSec })
    })
  }
  return joinClips(out, stepSec)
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

/** Make a take the one you hear between two steps, as far as it reaches. */
export function hearTake(lane: Lane, takeId: string, from: number, to: number, stepSec: number): Lane {
  const take = lane.takes.find((t) => t.id === takeId)
  if (!take) return lane
  const a = Math.max(from, take.start)
  const b = Math.min(to, take.start + take.duration / stepSec)
  if (b - a <= 1e-6) return lane
  const clip: Clip = { id: `c${newId().slice(1)}`, take: take.id, start: a, offset: (a - take.start) * stepSec, length: (b - a) * stepSec }
  return { ...lane, clips: joinClips([...cutClips(lane.clips, a, b, stepSec), clip], stepSec) }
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
 * they decide what the singer was singing; elsewhere the place it was recorded does.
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
  if (mine.length) for (const c of mine) add(c.offset, c.length, c.start)
  else add(0, take.duration, take.start)
  return out.sort((a, b) => a.from - b.from)
}

// ---------------------------------------------------------------------------
// Loading: anything from a file, the library, an account or a model goes
// through here. Loops saved by older versions become one-section songs.
// ---------------------------------------------------------------------------

const str = (v: unknown, fallback: string, max: number) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : fallback)
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])

export function normalizeTune(raw: unknown): TuneSettings {
  const tr = (raw ?? {}) as Record<string, unknown>
  return {
    on: tr.on !== false,
    strength: clamp(num(tr.strength, DEFAULT_TUNE.strength), 0, 1),
    speed: clamp(num(tr.speed, DEFAULT_TUNE.speed), 0, 0.5),
    followMelody: tr.followMelody !== false
  }
}

function normalizeLane(raw: Record<string, unknown>): Lane {
  const seen = new Set<string>()
  const takes: Take[] = list(raw.takes).slice(0, 100).flatMap((t) => {
    if (typeof t.id !== 'string' || !t.id || seen.has(t.id)) return []
    seen.add(t.id)
    const voice = (VOICES as readonly string[]).includes(t.voice as string) ? (t.voice as VoiceId) : undefined
    const source = normalizeSource(t.source)
    const kind: TakeKind = t.kind === 'generated' || t.kind === 'imported' ? t.kind : 'recorded'
    return [{
      id: t.id.slice(0, 60), name: str(t.name, 'Take', 60), kind,
      start: clamp(num(t.start, 0), 0, 1e5), duration: clamp(num(t.duration, 0), 0, MAX_SECONDS + 60),
      tune: normalizeTune(t.tune), ...(voice ? { voice } : {}), ...(source ? { source } : {})
    }]
  })
  const byId = new Map(takes.map((t) => [t.id, t]))
  const clips: Clip[] = list(raw.clips).slice(0, 2000).flatMap((c) => {
    const take = byId.get(c.take as string)
    if (!take) return []
    const offset = clamp(num(c.offset, 0), 0, take.duration)
    const length = clamp(num(c.length, 0), 0, take.duration - offset)
    if (length <= 0) return []
    return [{ id: str(c.id, `c${newId().slice(1)}`, 60), take: take.id, start: clamp(num(c.start, 0), 0, 1e5), offset, length }]
  })
  const mix = normalizeMix(raw.mix)
  return {
    id: str(raw.id, `l${newId().slice(1)}`, 60),
    name: str(raw.name, 'Vocal', 40),
    kind: raw.kind === 'music' ? 'music' : 'vocal',
    volume: clamp(num(raw.volume, 0.9), 0, 1),
    muted: raw.muted === true,
    takes,
    clips: clips.sort((a, b) => a.start - b.start),
    ...(mix ? { mix } : {})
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

  const partIds = new Set<string>()
  const parts: Part[] = list(r.parts).slice(0, MAX_PARTS).flatMap((x) => {
    const [t] = normalizeSong({ tracks: [{ ...x, notes: [] }] }).tracks
    if (partIds.has(t.id)) return []
    partIds.add(t.id)
    const { notes: _n, ...part } = t
    return [part]
  })

  const sectionIds = new Set<string>()
  let sections: Section[] = list(r.sections).slice(0, MAX_SECTIONS).flatMap((s) => {
    const id = str(s.id, `s${newId().slice(1)}`, 60)
    if (sectionIds.has(id)) return []
    sectionIds.add(id)
    const name = str(s.name, 'Section', 40)
    const bars = clamp(Math.round(num(s.bars, 4)), 1, MAX_BARS)
    const rawNotes = (s.notes && typeof s.notes === 'object' ? s.notes : {}) as Record<string, unknown>
    const notes: Section['notes'] = {}
    for (const part of parts) {
      const clean = cleanNotes(Object.hasOwn(rawNotes, part.id) ? rawNotes[part.id] : [], part.instrument, bars * STEPS_PER_BAR)
      if (clean.length) notes[part.id] = clean
    }
    return [{ id, name, kind: (SECTION_KINDS as readonly string[]).includes(s.kind as string) ? (s.kind as SectionKind) : kindOf(name), bars, notes }]
  })
  if (!sections.length) sections = [newSection('Verse', 4)]

  const slotIds = new Set<string>()
  let slots: Slot[] = list(r.slots).flatMap((s) => {
    if (typeof s.section !== 'string' || !sections.some((x) => x.id === s.section)) return []
    let id = str(s.id, `p${newId().slice(1)}`, 60)
    if (slotIds.has(id)) id = `p${newId().slice(1)}`
    slotIds.add(id)
    return [{ id, section: s.section }]
  })
  if (!slots.length) slots = sections.map((s) => newSlot(s.id))
  // Keep within the longest song the timeline holds.
  const room = MAX_SECONDS / stepSeconds(base.bpm)
  let used = 0
  slots = slots.slice(0, MAX_SLOTS).filter((s) => {
    const steps = sections.find((x) => x.id === s.section)!.bars * STEPS_PER_BAR
    if (used && used + steps > room) return false
    used += steps
    return true
  })
  sections = sections.filter((s) => slots.some((x) => x.section === s.id))

  const idea = normalizeIdea(r.idea)
  const ai = normalizeCredits(r.ai)
  const laneIds = new Set<string>()
  const lanes = list(r.lanes).slice(0, MAX_LANES).map(normalizeLane).filter((l) => !laneIds.has(l.id) && laneIds.add(l.id))
  return {
    version: 2, id: str(r.id, uniqueId('song'), 60), title: base.title, bpm: base.bpm, key: base.key, swing: base.swing, lyrics: base.lyrics,
    sections, slots, parts, lanes, bandMuted: r.bandMuted === true,
    master: normalizeMaster(r.master), release: normalizeRelease(r.release), ...(idea ? { idea } : {}), ...(ai ? { ai } : {})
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
      takes: l.takes.map((t) => ({ ...t, id: takes.get(t.id)! })),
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
