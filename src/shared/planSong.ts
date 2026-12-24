// From loose notes to a plan for a song: what it is about, its hook, and what
// each section says. The musician picks and changes; the plan only suggests.

import { callJson, type AiContext } from './claude'
import { notesBlock, quoteFrom, wordCount, type NoteText } from './notes'
import { normalizeIdeaSections, type IdeaQuote, type IdeaSection, type SongIdea } from './planner'
import { STEPS_PER_BAR } from './song'
import { kindOf, newSection, newSlot, nextName, relayout, type Project, type Section } from './project'

export interface PlanAnswer {
  question: string
  answer: string
}

export interface PlanSongRequest {
  notes: NoteText[]
  /** What the musician asked for in their own words; may be empty. */
  wish: string
  /** Replies to the questions of the plan before this one. */
  answers: PlanAnswer[]
  /** Words already written for the song. */
  lyrics: string
  /** What is known about the music, when there is any. */
  music: string
}

/** A suggestion to pick from. */
export interface IdeaOption {
  text: string
  /** Note it is quoted from, when it is the musician's own words. */
  note?: string
}

/** Something specific in a note and what the plan does with it. */
export interface IdeaSource extends IdeaQuote {
  use: string
}

export interface PlanDraft {
  message: string
  theme: string
  pointOfView: string
  mood: string
  titles: IdeaOption[]
  hooks: IdeaOption[]
  sections: IdeaSection[]
  sources: IdeaSource[]
  questions: string[]
}

export type PlanSongResult = { ok: true; plan: PlanDraft } | { ok: false; error: string }

const quoted = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'note'],
  properties: {
    text: { type: 'string' },
    note: { type: 'string', description: 'The id of the note it is copied from word for word, e.g. "n2". Empty when you wrote it.' }
  }
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'theme', 'pointOfView', 'mood', 'titles', 'hooks', 'sections', 'sources', 'questions'],
  properties: {
    message: { type: 'string', description: 'One or two sentences to the songwriter: what you heard in their notes.' },
    theme: { type: 'string', description: 'What the song is about, in one or two plain sentences, as specific as the notes allow.' },
    pointOfView: { type: 'string', description: 'Who is singing, to whom, and when, e.g. "I, to you, the morning after".' },
    mood: { type: 'string', description: 'A few words.' },
    titles: { type: 'array', items: quoted, description: 'Three to five titles.' },
    hooks: { type: 'array', items: quoted, description: 'Three to five lines the chorus could be built on.' },
    sections: {
      type: 'array',
      description: 'The song in playing order. List a chorus again each time it returns, under the same name.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'bars', 'says', 'lines'],
        properties: {
          name: { type: 'string', description: 'e.g. "Intro", "Verse 1", "Pre-Chorus", "Chorus", "Bridge", "Outro".' },
          bars: { type: 'integer', description: '1 to 16; usually 4 or 8.' },
          says: { type: 'string', description: 'One sentence: what the listener learns or feels here that they did not before.' },
          lines: { type: 'array', items: { type: 'string' }, description: "Phrases copied word for word from the notes that belong here. Leave it empty rather than write your own." }
        }
      }
    },
    sources: {
      type: 'array',
      description: 'The most specific things in the notes, and what the plan does with each.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['note', 'quote', 'use'],
        properties: {
          note: { type: 'string', description: 'The id of the note, e.g. "n1".' },
          quote: { type: 'string', description: 'Copied word for word from that note.' },
          use: { type: 'string', description: 'A few words, e.g. "the picture that opens verse 1".' }
        }
      }
    },
    questions: { type: 'array', items: { type: 'string' }, description: 'At most two short questions, only when the answer would change the song.' }
  }
}

const SYSTEM = `You help a songwriter turn their own notes into the plan for one song, inside Riff, a music studio. They sing it themselves, so it has to be theirs.

Read for what only this person could have written: names, places, objects, times of day, things somebody said, an odd turn of phrase. Build the song on those. Two or three of them carry a song better than ten.
- One song, one idea. If the notes hold several songs, choose the strongest and say in your message what you left for another day.
- Stay inside the notes. Don't add people, events or feelings that are not there. If they never say why someone left, the plan doesn't either.
- When the notes are thin or general, keep the plan modest and ask one or two short questions that would bring out something specific, like "What was on the table?" rather than "How did it feel?". Otherwise ask none.
- Copy phrases exactly when you say they come from a note, spelling and all. Riff checks every one against the note and throws away the ones that don't match.
- Prefer their own phrases for titles and hooks. A good hook is short, sings easily and means more the second time.
- Each section adds something: a verse shows, a chorus says it plainly, a bridge turns it round. Don't let verse 2 repeat verse 1.
- Aim for about three minutes, the voice in within 15 seconds and the first chorus within 50.
- Name repeated choruses the same. Give verses numbers.

Write plainly, like a co-writer at the kitchen table. No praise for its own sake.`

const list = (v: unknown, max: number) => (Array.isArray(v) ? v : []).slice(0, max).map((x) => (x ?? {}) as Record<string, unknown>)
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Notes with fewer words than this can't carry a song on their own. */
const THIN = 30

/** Believe nothing: quotes must stand in the notes, and what doesn't is no longer called a quote. */
export function normalizeDraft(raw: Record<string, unknown>, notes: NoteText[], idOf: (name: unknown) => string | undefined): PlanDraft {
  const options = (v: unknown, max: number, title = false): IdeaOption[] => {
    const out: IdeaOption[] = []
    for (const r of list(v, 8)) {
      const words = text(r.text, max).replace(/^["“](.*)["”]$/, '$1')
      if (!words || out.some((o) => o.text.toLowerCase() === words.toLowerCase())) continue
      const mine = quoteFrom(words, notes, idOf(r.note))
      // Titles may have their own capitals; a hook is sung the way it was written.
      out.push(mine ? { text: title ? words : mine.text, note: mine.note } : { text: words })
    }
    return out.slice(0, 5)
  }
  const sources: IdeaSource[] = []
  for (const r of list(raw.sources, 16)) {
    const q = quoteFrom(text(r.quote, 400), notes, idOf(r.note))
    if (q && !sources.some((s) => s.text === q.text)) sources.push({ ...q, use: text(r.use, 160) })
  }
  const taken = new Set<string>()
  const sections = normalizeIdeaSections(raw.sections).map((s) => ({
    ...s,
    lines: s.lines.flatMap((l) => {
      const q = quoteFrom(l, notes)
      // A line is sung in one place, apart from a chorus that comes back.
      if (!q || taken.has(`${s.name.toLowerCase()}|${q.text}`)) return []
      taken.add(`${s.name.toLowerCase()}|${q.text}`)
      return [q.text]
    })
  }))
  return {
    message: text(raw.message, 600), theme: text(raw.theme, 1000), pointOfView: text(raw.pointOfView, 300), mood: text(raw.mood, 300),
    titles: options(raw.titles, 80, true), hooks: options(raw.hooks, 300), sections: numberVerses(sections), sources,
    questions: (Array.isArray(raw.questions) ? raw.questions : []).map((q) => text(q, 200)).filter(Boolean).slice(0, 2)
  }
}

/** Two verses that say different things need different names, or they would share their words. */
function numberVerses(sections: IdeaSection[]): IdeaSection[] {
  const seen: IdeaSection[] = []
  for (const s of sections) {
    const twin = seen.find((x) => x.name.toLowerCase() === s.name.toLowerCase())
    const returns = !twin || ['chorus', 'pre-chorus', 'intro', 'break', 'outro'].includes(kindOf(s.name)) || twin.says === s.says
    seen.push(returns ? s : { ...s, name: nextName(s.name, seen.map((x) => x.name)) })
  }
  return seen
}

export async function planSong(ai: AiContext, req: PlanSongRequest): Promise<PlanSongResult> {
  const notes = req.notes.filter((n) => n.text.trim())
  if (!notes.length && !req.wish.trim()) return { ok: false, error: 'Pick a note with some words in it first.' }
  const block = notesBlock(notes)
  const thin = notes.reduce((n, x) => n + wordCount(x.text), 0) < THIN
  const content = [
    notes.length ? `My notes:\n\n${block.text}` : 'I have no notes for this one yet.',
    req.wish.trim() && `What I want: ${req.wish.trim()}`,
    req.answers.length && `You asked, and I answered:\n${req.answers.map((a) => `- ${a.question}\n  ${a.answer}`).join('\n')}`,
    req.lyrics.trim() && `Lyrics I already have:\n${req.lyrics.trim()}`,
    req.music.trim() && `The music so far:\n${req.music.trim()}`,
    thin && !req.answers.length ? 'My notes are short, so ask me what you need to know instead of filling it in.' : 'Plan the song.'
  ].filter(Boolean).join('\n\n')
  const res = await callJson(ai, {
    system: SYSTEM, messages: [{ role: 'user', content }], schema: SCHEMA, effort: 'medium',
    tooLongMessage: 'The plan was too long to finish. Pick fewer notes and try again.'
  })
  if (!res.ok) return res
  const plan = normalizeDraft(res.data, notes, block.idOf)
  if (!plan.theme && !plan.sections.length && !plan.questions.length) return { ok: false, error: 'The plan came back empty. Try again.' }
  return { ok: true, plan }
}

// ---------------------------------------------------------------------------
// Using a plan
// ---------------------------------------------------------------------------

/** No notes and no audio yet, so the sections are free to be laid out from a plan. */
export const canLayOut = (p: Project) => p.sections.every((s) => Object.values(s.notes).every((n) => !n.length)) && p.lanes.every((l) => !l.clips.length)

/** Lyrics to start from: a header for every part that is sung, with only the musician's own lines under them. */
export function seedLyrics(idea: SongIdea): string {
  const done = new Set<string>()
  const hook = idea.hookMine ? idea.hook : undefined
  let placed = !hook || !!idea.sections?.some((s) => s.lines.some((l) => l.toLowerCase() === hook.toLowerCase()))
  return (idea.sections ?? []).flatMap((s) => {
    const kind = kindOf(s.name)
    if (['intro', 'break', 'outro'].includes(kind) && !s.lines.length) return []
    const again = done.has(s.name.toLowerCase())
    done.add(s.name.toLowerCase())
    // A returning chorus only needs its name: that means the same words again.
    const lines = again ? [] : [...s.lines]
    if (!placed && kind === 'chorus') {
      lines.unshift(hook!)
      placed = true
    }
    return [[`[${s.name}]`, ...lines].join('\n')]
  }).join('\n\n')
}

/** Save the plan with the song. A song without music or words yet gets its sections and lyric sheet from it. */
export function applyIdea(p: Project, idea: SongIdea): Project {
  let next: Project = { ...p, idea, title: idea.title || p.title }
  if (idea.sections?.length && canLayOut(p)) {
    const byName = new Map<string, Section>()
    const slots = idea.sections.map((s) => {
      const key = s.name.toLowerCase()
      if (!byName.has(key)) byName.set(key, newSection(s.name, s.bars))
      return newSlot(byName.get(key)!.id)
    })
    next = relayout(next, { sections: [...byName.values()], slots })
  }
  // A lyric sheet nobody has written on yet follows the new plan.
  const untouched = !!p.idea && p.lyrics.trim() === seedLyrics(p.idea)
  if (!next.lyrics.trim() || untouched) next.lyrics = seedLyrics(idea)
  return next
}

/** Seconds a plan would last at a tempo. */
export const planSeconds = (sections: IdeaSection[], bpm: number) => (sections.reduce((n, s) => n + s.bars, 0) * STEPS_PER_BAR * 60) / bpm / 4
