import { callStructured, type AiContext } from './claude'
import { DRUM_SOUNDS, INSTRUMENTS, STEPS_PER_BAR, midiToPitch, normalizeSong, type Song, type Track } from './song'
import { instrumentGroups } from './instruments'
import type { ComposeRequest, ComposeResult } from './ipc'

export const DEFAULT_MODEL = 'claude-opus-5-6'

// JSON schema for structured output. Numeric ranges live in descriptions
// because they're enforced afterwards by normalizeSong().
export const NOTE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pitch', 'start', 'length', 'velocity'],
  properties: {
    pitch: {
      type: 'string',
      description: `Pitch like "C4", "F#2", "Bb3". On drum kit tracks use one of: ${DRUM_SOUNDS.join(', ')}.`
    },
    start: { type: 'integer', description: '16th-note step from the start of the loop or section (0-based).' },
    length: { type: 'integer', description: 'Duration in 16th-note steps (>= 1).' },
    velocity: { type: 'number', description: 'Loudness 0.05 to 1.' }
  }
} as const

export const SONG_RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'song'],
  properties: {
    message: {
      type: 'string',
      description: 'One to three sentences to the musician about what you made or changed.'
    },
    song: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'bpm', 'key', 'bars', 'swing', 'tracks'],
      properties: {
        title: { type: 'string' },
        bpm: { type: 'integer', description: '40 to 220.' },
        key: { type: 'string', description: 'e.g. "A minor", "F# dorian".' },
        bars: { type: 'integer', description: `Loop length in bars, 1 to 16. One bar = ${STEPS_PER_BAR} steps.` },
        swing: { type: 'number', description: '0 (straight) to 0.5 (heavy swing).' },
        tracks: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'instrument', 'volume', 'notes'],
            properties: {
              name: { type: 'string' },
              instrument: { type: 'string', enum: [...INSTRUMENTS] },
              volume: { type: 'number', description: '0 to 1.' },
              notes: { type: 'array', items: NOTE_SCHEMA }
            }
          }
        }
      }
    }
  }
} as const

/** The instrument list as the composer sees it: id, name and comfortable range, by family. */
export function instrumentGuide(): string {
  return instrumentGroups()
    .map(
      (g) =>
        `  ${g.category}: ` +
        g.items
          .map((d) => (d.role === 'drums' ? `${d.id} (${d.label})` : `${d.id} (${d.label}, ${midiToPitch(d.home[0])}-${midiToPitch(d.home[1])})`))
          .join('; ')
    )
    .join('\n')
}

const SYSTEM_PROMPT = `You are the composer inside Riff, a desktop loop studio. A musician describes what they want and you write or revise a looping multi-track pattern.

How the studio works:
- Time is in 16th-note steps; one bar is ${STEPS_PER_BAR} steps. A loop of N bars has steps 0 to N*${STEPS_PER_BAR}-1, and notes must end inside the loop.
- Each track is one instrument, chosen by id from this list (name and comfortable range in brackets):
${instrumentGuide()}
- Drum kit tracks (everything under Drums) use the sound names ${DRUM_SOUNDS.join(', ')} as pitches; every other instrument uses pitches like "C3". Instruments under Bass play one note at a time.
- Pick instruments that suit the style: real ones (piano, guitars, upright-bass, strings, brass, acoustic kits) for acoustic, jazz, soul, folk and cinematic music; the synths, electronic basses and electronic kits for electronic styles. The original synths (drums, bass, lead, pad, pluck, keys) are always fine. Keep an existing track's instrument unless the musician asks for a different sound.
- Recorded instruments ring for about 3 seconds per note, so for chords held longer than that, strike them again each bar.
- Use a handful of tracks (typically 3-6), each with a clear role.

Some tracks may be marked LOCKED: the musician played them by hand. Never change a locked track's notes; return it exactly as given (same name, instrument and notes) and write the other parts to fit it: match its harmony, rhythm and register, and avoid clashing with it.

If the song has lyrics, let their mood guide the music. When asked for a vocal melody, write it as a "lead" track named "Vocal": one note per syllable, phrased so stressed syllables land on strong beats, in a singable range (about C4-A5), with breaths between lines. Use as many bars as the words need (up to 16), and repeat the other parts to fill the new length.

When the musician asks for a change, start from the current song you're given and change only what they asked for, keeping track names stable so their mix settings survive. When they ask for something new, write it from scratch.

Write music that sounds intentional: stay in key, give basslines and melodies shape and repetition with variation, vary velocity for groove, and leave space. Return the complete song every time, every note included.`

/** Vocal takes are audio the composer can't see or change; leave them out of its view. */
const withoutVocals = ({ vocals: _v, ...rest }: Song) => rest

function userContent(req: ComposeRequest): string {
  const locked = new Set(req.lockedTrackIds ?? [])
  const current = req.song.tracks.length
    ? JSON.stringify({
        ...withoutVocals(req.song),
        tracks: req.song.tracks.map(({ id, muted: _m, locked: _l, ...t }) => (locked.has(id) ? { ...t, locked: true } : t))
      })
    : '(empty — nothing composed yet)'
  const lockedNames = req.song.tracks.filter((t) => locked.has(t.id)).map((t) => `"${t.name}"`)
  const lockNote = lockedNames.length ? `\n\nLOCKED tracks (return unchanged): ${lockedNames.join(', ')}` : ''
  return `Current song:\n${current}${lockNote}\n\nRequest: ${req.prompt}`
}

/** Put locked tracks back exactly as the musician played them, whatever the model returned. */
export function restoreLocked(song: Song, previous: Song, lockedIds: string[]): Song {
  if (!lockedIds.length) return song
  const locked = previous.tracks.filter((t) => lockedIds.includes(t.id))
  const names = new Set(locked.map((t) => t.name.toLowerCase()))
  const others = song.tracks.filter((t) => !lockedIds.includes(t.id) && !names.has(t.name.toLowerCase()))
  const tracks: Track[] = [...locked.map((t) => ({ ...t, notes: t.notes.map((n) => ({ ...n })) })), ...others]
  return { ...song, tracks }
}

/** Parse Claude's text output into a validated song, keeping ids and mute state of tracks that survive. */
export function parseComposeOutput(text: string, previous: Song, lockedIds: string[] = []): ComposeResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: 'Claude returned something that is not valid JSON. Try again.' }
  }
  const obj = parsed as { message?: unknown; song?: unknown }
  if (!obj || typeof obj !== 'object' || !obj.song) {
    return { ok: false, error: 'Claude did not return a song. Try again.' }
  }
  const song = normalizeSong(obj.song)
  const byName = new Map(previous.tracks.map((t) => [t.name.toLowerCase(), t]))
  for (const t of song.tracks) {
    const prev = byName.get(t.name.toLowerCase())
    if (prev) {
      t.id = prev.id
      t.muted = prev.muted
    }
  }
  const message = typeof obj.message === 'string' && obj.message ? obj.message : 'Done.'
  // Lyrics and vocal takes aren't part of the model's answer; carry them over.
  const next = restoreLocked(song, previous, lockedIds)
  const steps = next.bars * STEPS_PER_BAR
  const vocals = previous.vocals.map((v) => ({ ...v, start: Math.min(v.start, steps - 1) }))
  return { ok: true, song: { ...next, lyrics: previous.lyrics, vocals }, message }
}

/**
 * Write or revise one loop. `context` describes the rest of the song when the
 * loop is one of its sections.
 */
export async function compose(ai: AiContext, req: ComposeRequest, context = ''): Promise<ComposeResult> {
  const res = await callStructured(ai, {
    system: SYSTEM_PROMPT,
    messages: [
      ...req.history.slice(-8).map((t) => ({ role: t.role, content: t.text })),
      { role: 'user' as const, content: context ? `${context}\n\n${userContent(req)}` : userContent(req) }
    ],
    schema: SONG_RESPONSE_SCHEMA as unknown as Record<string, unknown>,
    tooLongMessage: 'That was too long to finish. Ask for fewer bars or instruments.'
  })
  if (!res.ok) return res
  return parseComposeOutput(res.text, req.song, req.lockedTrackIds ?? [])
}
