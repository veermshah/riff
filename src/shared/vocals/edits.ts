// Changes a singer made to single notes. They are kept as moments in the take
// (seconds), never as positions in the song, so they hold when sections move.

import { clamp, num } from '../song'
import { frameAt, measureNote, type Singing, type VoiceNote } from './notes'

export interface NoteEdit {
  /** Any moment inside the note, seconds into the take. */
  at: number
  /** Sing this pitch instead (MIDI, may have a fraction). */
  pitch?: number
  /** 0..1, instead of the take's amount. */
  amount?: number
  /** 0..2, instead of the take's vibrato. */
  vibrato?: number
  /** Leave it exactly as sung. */
  asSung?: boolean
}

export interface TakeEdits {
  /** Moments where a note was split. */
  cuts?: number[]
  /** Moments where two notes were made one. */
  joins?: number[]
  notes?: NoteEdit[]
}

export type EditedNote = VoiceNote & { edit?: NoteEdit }

/** Shortest note a split may leave. */
const LEAST = 0.05
const near = (a: number, b: number) => Math.abs(a - b) < 0.03

export function normalizeEdits(raw: unknown): TakeEdits | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const times = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is number => typeof t === 'number' && t >= 0 && t < 1e5).slice(0, 5000) : [])
  const cuts = times(r.cuts)
  const joins = times(r.joins)
  const notes = (Array.isArray(r.notes) ? r.notes : []).slice(0, 5000).flatMap((n): NoteEdit[] => {
    const e = (n ?? {}) as Record<string, unknown>
    if (typeof e.at !== 'number' || !(e.at >= 0)) return []
    const edit: NoteEdit = {
      at: e.at,
      ...(typeof e.pitch === 'number' ? { pitch: clamp(num(e.pitch, 60), 12, 120) } : {}),
      ...(typeof e.amount === 'number' ? { amount: clamp(num(e.amount, 1), 0, 1) } : {}),
      ...(typeof e.vibrato === 'number' ? { vibrato: clamp(num(e.vibrato, 1), 0, 2) } : {}),
      ...(e.asSung === true ? { asSung: true } : {})
    }
    return Object.keys(edit).length > 1 ? [edit] : []
  })
  return tidy({ cuts, joins, notes })
}

/** Leave out what is empty, so an untouched take stays untouched. */
function tidy(e: TakeEdits): TakeEdits | undefined {
  const out: TakeEdits = {}
  if (e.cuts?.length) out.cuts = [...e.cuts].sort((a, b) => a - b)
  if (e.joins?.length) out.joins = [...e.joins].sort((a, b) => a - b)
  if (e.notes?.length) out.notes = [...e.notes].sort((a, b) => a.at - b.at)
  return Object.keys(out).length ? out : undefined
}

/** The notes of a take after splits and joins, each with what was changed about it. */
export function editedNotes(s: Singing, edits: TakeEdits | undefined): EditedNote[] {
  if (!edits) return s.notes
  let notes: VoiceNote[] = s.notes
  for (const t of edits.joins ?? []) {
    const i = notes.findIndex((n, k) => k + 1 < notes.length && t > n.to - 0.03 && t < notes[k + 1].from + 0.03)
    if (i >= 0) notes = [...notes.slice(0, i), measureNote(s, notes[i].from, notes[i + 1].to), ...notes.slice(i + 2)]
  }
  for (const t of edits.cuts ?? []) {
    const i = notes.findIndex((n) => t > n.from + LEAST - 1e-6 && t < n.to - LEAST + 1e-6)
    if (i >= 0) notes = [...notes.slice(0, i), measureNote(s, notes[i].from, t), measureNote(s, t, notes[i].to), ...notes.slice(i + 1)]
  }
  return notes.map((n) => {
    const edit = edits.notes?.find((e) => e.at >= n.from && e.at < n.to)
    return edit ? { ...n, edit } : n
  })
}

/** Change something about one note; `undefined` values go back to the take's own setting. */
export function editNote(edits: TakeEdits | undefined, note: EditedNote, patch: Partial<Omit<NoteEdit, 'at'>> | null): TakeEdits | undefined {
  const others = (edits?.notes ?? []).filter((e) => !(e.at >= note.from && e.at < note.to))
  const next: NoteEdit | null = patch && { ...note.edit, ...patch, at: (note.from + note.to) / 2 }
  if (next) for (const k of Object.keys(next) as (keyof NoteEdit)[]) if (next[k] === undefined || next[k] === false) delete next[k]
  return tidy({ ...edits, notes: next && Object.keys(next).length > 1 ? [...others, next] : others })
}

/** Split a note in two. Both halves keep what was changed about it. */
export function splitNote(edits: TakeEdits | undefined, note: EditedNote, at: number): TakeEdits | undefined {
  if (at < note.from + LEAST || at > note.to - LEAST) return edits
  const rejoined = edits?.joins?.some((j) => near(j, at))
  const others = (edits?.notes ?? []).filter((e) => !(e.at >= note.from && e.at < note.to))
  const halves = note.edit ? [{ ...note.edit, at: (note.from + at) / 2 }, { ...note.edit, at: (at + note.to) / 2 }] : []
  return tidy({
    joins: rejoined ? edits!.joins!.filter((j) => !near(j, at)) : edits?.joins,
    cuts: rejoined ? edits?.cuts : [...(edits?.cuts ?? []), at],
    notes: [...others, ...halves]
  })
}

/** Make two neighbouring notes one. It keeps the changes of the first. */
export function joinNotes(edits: TakeEdits | undefined, a: EditedNote, b: EditedNote): TakeEdits | undefined {
  const cut = edits?.cuts?.find((c) => near(c, a.to) && near(c, b.from))
  const others = (edits?.notes ?? []).filter((e) => !(e.at >= a.from && e.at < b.to))
  return tidy({
    cuts: edits?.cuts?.filter((c) => c !== cut),
    joins: cut === undefined ? [...(edits?.joins ?? []), (a.to + b.from) / 2] : edits?.joins,
    notes: a.edit ? [...others, { ...a.edit, at: (a.from + b.to) / 2 }] : others
  })
}

/** Whether there is voice at a moment (a split in silence would do nothing). */
export const voicedAt = (s: Singing, t: number) => !!s.track.f0[frameAt(s.track, t)]
