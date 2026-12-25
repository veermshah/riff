import { callStructured, type AiContext } from './claude'
import { DRUM_SOUNDS, INSTRUMENTS, STEPS_PER_BAR, midiToPitch, normalizeSong, spelled, type Song, type Track } from './song'
import { instrumentGroups } from './instruments'
import { NOTE_SCHEMA } from './noteSchema'
import type { ComposeRequest, ComposeResult } from './ipc'
import { CRAFT } from './style'

export { NOTE_SCHEMA }
export const DEFAULT_MODEL = 'claude-opus-5-6'

// JSON schema for structured output. Numeric ranges live in descriptions
// because they're enforced afterwards by normalizeSong().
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

/** The instrument list as the composer sees it: id, name, comfortable range and what it is good for, by family. The best ones have a star, which isn't part of the id. */
export function instrumentGuide(): string {
  return instrumentGroups()
    .map(
      (g) =>
        `  ${g.category}: ` +
        g.items
          .map((d) => `${d.id}${d.studio ? '*' : ''} (${[d.label, ...(d.role === 'drums' ? [] : [`${midiToPitch(d.home[0])}-${midiToPitch(d.home[1])}`]), ...(d.about ? [d.about] : [])].join(', ')})`)
          .join('; ')
    )
    .join('\n')
}

const SYSTEM_PROMPT = `You are the composer inside Riff, a desktop loop studio. A musician describes what they want and you write or revise a looping multi-track pattern.

How the studio works:
- Time is in 16th-note steps; one bar is ${STEPS_PER_BAR} steps. A loop of N bars has steps 0 to N*${STEPS_PER_BAR}-1, and notes must end inside the loop.
- Each track is one instrument, chosen by id from this list (name and comfortable range in brackets; * marks the best-sounding ones and isn't part of the id):
${instrumentGuide()}
- Drum kit tracks (everything under Drums) use the sound names ${DRUM_SOUNDS.join(', ')} as pitches; every other instrument uses pitches like "C3". Instruments under Bass play one note at a time.
- Pick instruments that suit the style: real ones (piano, guitars, upright-bass, strings, brass, acoustic kits) for acoustic, jazz, soul, folk and cinematic music; the synths, electronic basses and electronic kits for electronic styles. The original synths (drums, bass, lead, pad, pluck, keys) are always fine. Keep an existing track's instrument unless the musician asks for a different sound.
- Recorded instruments ring for about 3 seconds per note, so for chords held longer than that, strike them again each bar.
- Use a handful of tracks (typically 3-6), each with a clear role.

Some tracks may be marked LOCKED: the musician played them by hand. Never change a locked track's notes; return it exactly as given (same name, instrument and notes) and write the other parts to fit it: match its harmony, rhythm and register, and avoid clashing with it.

If the song has lyrics, let their mood guide the music. When asked for a vocal melody, write it as a "lead" track named "Vocal": one note per syllable, phrased so stressed syllables land on strong beats, in a singable range (about C4-A5), with breaths between lines. Use as many bars as the words need (up to 16), and repeat the other parts to fill the new length.

When the musician asks for a change, start from the current song you're given and change only what they asked for, keeping track names stable so their mix settings survive. When they ask for something new, write it from scratch.

${CRAFT}

When the musician names an artist, a band or a song, they want that feel: work from how that music is made, but write something new. Never reuse a melody, riff, bassline or hook from an existing recording, and leave names out of the title and the track names.

Write music that sounds intentional, and leave space. Return the complete song every time, every note included.`

/** Vocal takes are audio the composer can't see or change; leave them out of its view. */
const withoutVocals = ({ vocals: _v, ...rest }: Song) => rest

function userContent(req: ComposeRequest): string {
  const locked = new Set(req.lockedTrackIds ?? [])
  const current = req.song.tracks.length
    ? JSON.stringify({
        ...withoutVocals(req.song),
        // What is played, not how it is mixed: that isn't part of the answer.
        tracks: req.song.tracks.map(({ id, name, instrument, volume, notes }) => ({ name, instrument, volume, notes: spelled(notes), ...(locked.has(id) ? { locked: true } : {}) }))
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

/** Parse the AI's text output into a validated song, keeping ids and mute state of tracks that survive. */
export function parseComposeOutput(text: string, previous: Song, lockedIds: string[] = []): ComposeResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: "The answer came back in a form Riff can't read. Try again." }
  }
  const obj = parsed as { message?: unknown; song?: unknown }
  if (!obj || typeof obj !== 'object' || !obj.song) {
    return { ok: false, error: 'No song came back. Try again.' }
  }
  const song = normalizeSong(obj.song)
  const byName = new Map(previous.tracks.map((t) => [t.name.toLowerCase(), t]))
  for (const t of song.tracks) {
    const prev = byName.get(t.name.toLowerCase())
    if (prev) {
      t.id = prev.id
      t.muted = prev.muted
      if (prev.mix) t.mix = prev.mix
      if (prev.feel) t.feel = prev.feel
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
