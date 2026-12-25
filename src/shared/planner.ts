import { clamp, num } from './song'

/** A phrase that stands word for word in one of the musician's notes. */
export interface IdeaQuote {
  text: string
  /** Id of the note. */
  note: string
}

export interface IdeaSection {
  name: string
  /** 1 to 16 */
  bars: number
  /** What this part of the song tells the listener. */
  says: string
  /** The musician's own lines to sing here. */
  lines: string[]
}

/** What a song is about, worked out from the musician's notes. Saved with the song. */
export interface SongIdea {
  theme: string
  pointOfView?: string
  mood?: string
  title?: string
  /** The line the song keeps coming back to. */
  hook?: string
  /** The hook is in the musician's own words. */
  hookMine?: boolean
  /** In playing order; a chorus that returns is listed again. */
  sections?: IdeaSection[]
  quotes?: IdeaQuote[]
  /** Ids of the notes it grew from. */
  notes?: string[]
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const items = (v: unknown, max: number) => (Array.isArray(v) ? v : []).slice(0, max)

export function normalizeIdeaSections(raw: unknown): IdeaSection[] {
  return items(raw, 24).flatMap((x) => {
    const r = (x ?? {}) as Record<string, unknown>
    const name = text(r.name, 40)
    if (!name) return []
    return [{
      name, bars: clamp(Math.round(num(r.bars, 8)), 1, 16), says: text(r.says, 500),
      lines: items(r.lines, 16).map((l) => text(l, 300)).filter(Boolean)
    }]
  })
}

export function normalizeIdea(raw: unknown): SongIdea | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  const [theme, pointOfView, mood, title, hook] = [text(r.theme, 1000), text(r.pointOfView, 300), text(r.mood, 300), text(r.title, 80), text(r.hook, 300)]
  const sections = normalizeIdeaSections(r.sections)
  const quotes = items(r.quotes, 24).flatMap((x) => {
    const q = (x ?? {}) as Record<string, unknown>
    const [words, note] = [text(q.text, 400), text(q.note, 60)]
    return words && note ? [{ text: words, note }] : []
  })
  const notes = [...new Set(items(r.notes, 50).map((x) => text(x, 60)).filter(Boolean))]
  if (!theme && !title && !hook && !sections.length) return undefined
  return {
    theme,
    ...(pointOfView ? { pointOfView } : {}), ...(mood ? { mood } : {}), ...(title ? { title } : {}),
    ...(hook ? { hook, ...(r.hookMine === true ? { hookMine: true } : {}) } : {}),
    ...(sections.length ? { sections } : {}), ...(quotes.length ? { quotes } : {}), ...(notes.length ? { notes } : {})
  }
}

/** The plan in words, for whoever writes the lyrics or the music. */
export function ideaText(idea: SongIdea): string {
  return [
    idea.theme && `About: ${idea.theme}`,
    idea.pointOfView && `Who is singing to whom: ${idea.pointOfView}`,
    idea.mood && `Mood: ${idea.mood}`,
    idea.hook && `Hook: "${idea.hook}"${idea.hookMine ? ' (my own words, keep them exactly)' : ''}`,
    ...(idea.sections?.length
      ? ['Sections in order:', ...idea.sections.map((s) => `- ${s.name}, ${s.bars} bars${s.says ? `: ${s.says}` : ''}${s.lines.length ? ` My own lines for it: ${s.lines.map((l) => `"${l}"`).join(', ')}` : ''}`)]
      : [])
  ].filter(Boolean).join('\n')
}
