import { callJson, type AiContext } from './claude'
import { notesBlock, quoteFrom, type NoteText } from './notes'
import { ideaText, type SongIdea } from './planner'
import { describeRoom, misfits, type LyricRoom } from './singPlan'
import type { Track } from './song'
import { countSyllables } from './syllables'

export interface LyricLine {
  text: string
  /** True when the line is the musician's own, unchanged. */
  mine: boolean
}

export interface LyricSection {
  label: string
  lines: LyricLine[]
}

export interface LyricsRequest {
  /** What the musician has written so far (may include [Section] headers). */
  lyrics: string
  /** What they want: "finish this verse", "write a chorus", … */
  instruction: string
  /** When true, their lines must come back word for word. */
  keepMine: boolean
  /** Lines that are too long to sing in time: rewrite these and nothing else. */
  easier?: string[]
  /** How many syllables there is time for in each section. */
  room?: LyricRoom[]
  song: SongFacts
  /** The plan for the song and the notes it came from, when there are any. */
  idea?: SongIdea
  notes?: NoteText[]
}

/** What a co-writer needs to know about the music. */
export interface SongFacts {
  title: string
  bpm: number
  key: string
  tracks: Pick<Track, 'name' | 'instrument'>[]
}

export type LyricsResult =
  | { ok: true; sections: LyricSection[]; message: string; missing: string[] }
  | { ok: false; error: string }

const HEADER = /^\s*\[(.+?)\]\s*$/

/** The musician's own lyric lines, without section headers or blank lines. */
export function userLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !HEADER.test(l))
}

/** Text form used in the editor: "[Verse 1]" headers, blank line between sections. */
export function sectionsToText(sections: LyricSection[]): string {
  return sections
    .map((s) => [`[${s.label}]`, ...s.lines.map((l) => l.text)].join('\n'))
    .join('\n\n')
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Trust but verify: a line only counts as "mine" if it really matches one of
 * the musician's lines or stands word for word in one of their notes, and we
 * report any of their lines that went missing.
 */
export function checkLyrics(sections: LyricSection[], original: string, notes: NoteText[] = []): { sections: LyricSection[]; missing: string[] } {
  const mine = userLines(original)
  // normalised text -> the writer's original spellings still unclaimed
  const pool = new Map<string, string[]>()
  for (const l of mine) pool.set(norm(l), [...(pool.get(norm(l)) ?? []), l])
  const fixed = sections.map((s) => ({
    label: s.label.trim() || 'Section',
    lines: s.lines
      .filter((l) => typeof l.text === 'string' && l.text.trim())
      .map((l) => {
        const left = pool.get(norm(l.text))
        // Matched one of theirs: use their exact spelling, not the model's copy.
        if (left?.length) return { text: left.shift()!, mine: true }
        const quote = quoteFrom(l.text, notes, undefined, 3)
        if (quote) return { text: quote.text, mine: true }
        return { text: l.text.trim(), mine: false }
      })
  }))
  const missing = [...pool.values()].flat()
  return { sections: fixed.filter((s) => s.lines.length), missing }
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'sections'],
  properties: {
    message: { type: 'string', description: 'One or two sentences to the songwriter about what you wrote and why.' },
    sections: {
      type: 'array',
      description: 'The complete lyrics, in order, including every line the songwriter already wrote.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'lines'],
        properties: {
          label: { type: 'string', description: 'e.g. "Verse 1", "Pre-Chorus", "Chorus", "Bridge", "Outro".' },
          lines: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['text', 'mine'],
              properties: {
                text: { type: 'string' },
                mine: { type: 'boolean', description: "True only for the songwriter's own line, copied exactly." }
              }
            }
          }
        }
      }
    }
  }
} as const

const SYSTEM = `You are a co-writer helping a songwriter finish lyrics inside Riff, a music studio. They give you what they've written and what they want next.

Write like a good collaborator, not a greeting card:
- Match their voice: point of view, tense, vocabulary, tone and imagery. Extend their images and ideas instead of starting new ones.
- Match the music. You are told how many lines each section has room for and how many syllables fit in a line. A line with too many can't be sung in time, however good it is, so count every line. Shorter is easier: held notes and gaps sound better than crammed words. Where the melody is written, give each phrase its line with that many syllables, and put stressed syllables and open vowels on its long notes.
- Match their craft: follow the rhyme scheme they set up (or a natural one if none), keep matching lines of a verse the same length so they sing to the same melody, and keep stresses landing in similar places.
- Choruses should be short, repeatable and hold the song's central idea or hook; verses carry the story and specific detail; a bridge turns or reframes.
- Prefer concrete, specific images over clichés and abstractions. Let it be singable: open vowels on long notes, no tongue-twisters.
- If they name an artist or a song, they mean the way it is written: how close the voice stands, plain or crowded lines, how a story is told, the kind of detail, how it rhymes. Write that way in new words. Never quote or closely follow an existing lyric, and don't put the artist or their song in the text.
- Do only what was asked. "Finish this verse" means complete the current section, not write the whole song.

Return the complete lyrics as sections, including every one of their existing lines.`

export function songContext(song: SongFacts): string {
  const parts = song.tracks.map((t) => `${t.name} (${t.instrument})`).join(', ')
  return `Song: "${song.title}", ${song.bpm} bpm, ${song.key}${parts ? `, instruments: ${parts}` : ''}.`
}

/** The plan and the notes behind it, for a prompt. */
export function ideaContext(idea: SongIdea | undefined, notes: NoteText[]): string {
  return [
    idea && `My plan for this song:\n${ideaText(idea)}\n\n`,
    notes.length && `My notes for it. Draw on what is specific in them, and don't invent facts about my life that aren't there. A line you take from them word for word is mine:\n\n${notesBlock(notes).text}\n\n`
  ].filter(Boolean).join('')
}

export async function writeLyrics(ai: AiContext, req: LyricsRequest): Promise<LyricsResult> {
  const notes = (req.notes ?? []).filter((n) => n.text.trim())
  const keepRule = req.easier?.length
    ? `These lines have more syllables than there is time to sing:\n${req.easier.map((l) => `- ${l}`).join('\n')}\nRewrite each of them shorter, keeping its meaning, rhyme and place. Return every other line exactly as it is.`
    : req.keepMine
      ? 'Keep every one of my lines exactly as written, in the same order, and mark them mine: true. Write new lines around them.'
      : 'You may revise my lines to improve them. Mark a line mine: true only if you left it exactly as I wrote it.'
  const room = req.room ?? []
  const content = `${songContext(req.song)}

${room.length ? `${describeRoom(room, req.song.bpm)}\n\n` : ''}${ideaContext(req.idea, notes)}My lyrics so far:
${req.lyrics.trim() || '(nothing yet)'}

What I want: ${req.instruction}

${keepRule}`

  const res = await callJson<{ message?: unknown; sections?: unknown }>(ai, {
    system: SYSTEM,
    messages: [{ role: 'user', content }],
    schema: SCHEMA as unknown as Record<string, unknown>,
    effort: 'medium',
    tooLongMessage: 'The lyrics were too long to finish. Ask for one section at a time.'
  })
  if (!res.ok) return res
  const parsed = res.data
  if (!Array.isArray(parsed.sections)) return { ok: false, error: 'No lyrics came back. Try again.' }
  const raw = (parsed.sections as unknown[]).map((s) => {
    const r = (s ?? {}) as { label?: unknown; lines?: unknown }
    return {
      label: typeof r.label === 'string' ? r.label : 'Section',
      lines: Array.isArray(r.lines)
        ? (r.lines as unknown[]).map((l) => {
            const x = (l ?? {}) as { text?: unknown }
            return { text: typeof x.text === 'string' ? x.text : '', mine: false }
          })
        : []
    }
  })
  const checked = checkLyrics(raw, req.lyrics, notes)
  await shorten(ai, checked.sections, room, req)
  const dropped = req.easier?.length ? checked.missing.filter((l) => !req.easier!.some((x) => norm(x) === norm(l))) : checked.missing
  return {
    ok: true,
    sections: checked.sections,
    missing: req.keepMine || req.easier?.length ? dropped : [],
    message: typeof parsed.message === 'string' && parsed.message ? parsed.message : 'Here you go.'
  }
}

const SHORTER = {
  type: 'object',
  additionalProperties: false,
  required: ['lines'],
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['number', 'text'],
        properties: { number: { type: 'integer' }, text: { type: 'string', description: 'The new line.' } }
      }
    }
  }
} as const

/** Language models can't count syllables reliably, so Riff does, and sends back the lines there is no time for. */
async function shorten(ai: AiContext, sections: LyricSection[], room: LyricRoom[], req: LyricsRequest): Promise<void> {
  if (!room.length) return
  for (let round = 0; round < 2; round++) {
    const long = misfits(sections, room, req.song.bpm).filter((m) => !sections[m.section].lines[m.line].mine)
    if (!long.length) return
    const res = await callJson<{ lines?: unknown }>(ai, {
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: `These are the lyrics:\n\n${sectionsToText(sections)}\n\nSome lines have more syllables than there is time to sing. Rewrite each one so it fits, keeping its meaning and its rhyme:\n${long.map((m, i) => `${i + 1}. "${m.text}" has ${m.syllables} syllables (counted for you, trust the number). ${m.max} is the most, ${Math.max(3, m.max - 2)} is better.`).join('\n')}`
      }],
      schema: SHORTER as unknown as Record<string, unknown>,
      effort: 'low',
      tooLongMessage: ''
    })
    // The lyrics are already good to use; what is still too long is marked for the musician.
    if (!res.ok || !Array.isArray(res.data.lines)) return
    for (const raw of res.data.lines as { number?: unknown; text?: unknown }[]) {
      const m = long[Number(raw?.number) - 1]
      if (!m || typeof raw.text !== 'string') continue
      const text = raw.text.replace(/\s+/g, ' ').trim()
      if (text && !HEADER.test(text) && countSyllables(text) < m.syllables) sections[m.section].lines[m.line] = { text, mine: false }
    }
  }
}
