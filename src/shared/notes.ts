// The notebook: thoughts, lines and voice memos. Notes belong to the person,
// not to one song, so a line written on a bus can end up in any of them.

import { clamp, num, uniqueId } from './song'

export interface IdeaNote {
  id: string
  text: string
  createdAt: number
  updatedAt: number
  source?: 'typed' | 'file' | 'voice'
  /** Songs that were planned from this note. */
  songs?: string[]
  /** Name of the file it was imported from. */
  from?: string
  /** A voice memo goes with it. The sound is stored separately, under the note's id. */
  memo?: Memo
}

export interface Memo {
  /** Seconds. */
  duration: number
  /** Set when it was hummed to a click: the tempo, with the first beat at the very start. */
  bpm?: number
}

/** What an AI job is given of a note. */
export type NoteText = Pick<IdeaNote, 'id' | 'text'>

/** Room for a long notebook file; imports split well before this. */
export const MAX_NOTE = 50000
export const MAX_MEMO_SECONDS = 300

const SOURCES = ['typed', 'file', 'voice'] as const

export function newNote(text: string, source: IdeaNote['source'] = 'typed', extra: Partial<IdeaNote> = {}, now = Date.now()): IdeaNote {
  return { id: uniqueId('n'), text: text.slice(0, MAX_NOTE), createdAt: now, updatedAt: now, source, ...extra }
}

/** Anything stored, synced or imported goes through here. Null for something that is no note at all. */
export function normalizeNote(raw: unknown): IdeaNote | null {
  const r = (raw ?? {}) as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id || typeof r.text !== 'string') return null
  const m = (r.memo ?? null) as Record<string, unknown> | null
  const duration = m ? clamp(num(m.duration, 0), 0, MAX_MEMO_SECONDS) : 0
  const createdAt = num(r.createdAt, 0)
  const songs = Array.isArray(r.songs) ? [...new Set(r.songs.filter((x): x is string => typeof x === 'string' && !!x))].slice(0, 200) : []
  return {
    id: r.id.slice(0, 60), text: r.text.slice(0, MAX_NOTE), createdAt, updatedAt: num(r.updatedAt, createdAt),
    ...(SOURCES.includes(r.source as 'typed') ? { source: r.source as IdeaNote['source'] } : {}),
    ...(songs.length ? { songs } : {}),
    ...(typeof r.from === 'string' && r.from ? { from: r.from.slice(0, 120) } : {}),
    ...(duration > 0 ? { memo: { duration, ...(typeof m!.bpm === 'number' && m!.bpm >= 40 && m!.bpm <= 220 ? { bpm: m!.bpm } : {}) } } : {})
  }
}

/** Heading marks and list dashes are for the eye, not part of the words. */
const plainLine = (l: string) => l.replace(/^\s*(#{1,6}\s+|[-*•]\s+|>\s*)/, '').replace(/(\*\*|__)(.+?)\1/g, '$2').trim()

const textLines = (n: Pick<IdeaNote, 'text'>) => n.text.split('\n').map(plainLine).filter(Boolean)

/** The first line, which is how people remember their notes. */
export function noteTitle(n: Pick<IdeaNote, 'text' | 'memo'>): string {
  const first = textLines(n)[0] ?? ''
  if (!first) return n.memo ? 'Voice memo' : 'Empty note'
  return first.length > 80 ? `${first.slice(0, 78).trimEnd()}…` : first
}

/** What follows the first line, on one line. */
export const notePreview = (n: Pick<IdeaNote, 'text'>) => textLines(n).slice(1).join(' / ').slice(0, 220)

/** Accents and case don't matter when looking for something. */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘]/g, "'").toLowerCase()

/** Notes that contain every word that was typed. */
export function searchNotes<T extends Pick<IdeaNote, 'text' | 'from'>>(notes: T[], query: string): T[] {
  const words = plain(query).split(/\s+/).filter(Boolean)
  if (!words.length) return notes
  return notes.filter((n) => {
    const text = plain(`${n.text}\n${n.from ?? ''}`)
    return words.every((w) => text.includes(w))
  })
}

export const wordCount = (text: string) => text.match(/[\p{L}\p{N}]+(['’][\p{L}]+)*/gu)?.length ?? 0

// ---------------------------------------------------------------------------
// Quotes. When something is said to come from a note, it has to be there.
// ---------------------------------------------------------------------------

/** Text with its case, spacing and typographic marks evened out, and where each character came from. */
function fold(text: string): { s: string; at: number[] } {
  let s = ''
  const at: number[] = []
  for (let i = 0; i < text.length; i++) {
    let c = text[i]
    if (/[*_#>`]/.test(c)) continue
    if (/\s/.test(c)) {
      if (s && s.at(-1) !== ' ') { s += ' '; at.push(i) }
      continue
    }
    if (/[’‘´]/.test(c)) c = "'"
    else if (/[“”„«»]/.test(c)) c = '"'
    else if (/[–—−]/.test(c)) c = '-'
    // One character in, one out, so positions stay true.
    const low = c.toLowerCase()
    s += low.length === 1 ? low : c
    at.push(i)
  }
  return { s, at }
}

const EDGE = /^[\s"'.,;:!?…-]+|[\s"',;:…-]+$/g
const letter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c)

/** The words in a note that a quote refers to, exactly as they were written there; null when they aren't. */
export function findQuote(quote: string, text: string, minWords = 2): string | null {
  const q = fold(quote).s.replace(EDGE, '')
  if (wordCount(q) < minWords) return null
  const t = fold(text)
  for (let from = t.s.indexOf(q); from >= 0; from = t.s.indexOf(q, from + 1)) {
    const end = from + q.length
    // "art" is not a quote from "heart".
    if (letter(t.s[from - 1]) && letter(q[0])) continue
    if (letter(t.s[end]) && letter(q.at(-1))) continue
    return text.slice(t.at[from], t.at[end - 1] + 1).replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim()
  }
  return null
}

/** Look for a quote in the note it names first, then in the others. */
export function quoteFrom(quote: string, notes: NoteText[], named?: string, minWords = 2): { text: string; note: string } | null {
  const order = [...notes.filter((n) => n.id === named), ...notes.filter((n) => n.id !== named)]
  for (const n of order) {
    const text = findQuote(quote, n.text, minWords)
    if (text) return { text, note: n.id }
  }
  return null
}

/** Most of what a request can carry; the rest of a very long notebook is left out. */
const MAX_PROMPT = 60000

/** Notes for a prompt, under short names the model can point back to. */
export function notesBlock(notes: NoteText[]): { text: string; idOf: (name: unknown) => string | undefined } {
  const share = Math.floor(MAX_PROMPT / Math.max(1, notes.length))
  const text = notes.map((n, i) => `<note id="n${i + 1}">\n${n.text.trim().slice(0, Math.max(share, 400))}\n</note>`).join('\n\n')
  return { text, idOf: (name) => (typeof name === 'string' ? notes[Number(/^n?(\d+)$/.exec(name.trim())?.[1] ?? 0) - 1]?.id : undefined) }
}
