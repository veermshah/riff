import { callJson, type AiContext } from './claude'
import { MAX_SOUND } from './project'

// "Something like …": what makes a kind of music sound the way it does, in
// words that the arranger, the mixer and an AI band can all follow. Names are
// a way for the musician to say what they mean. They never travel further:
// the recipe describes the sound, and the song is a new one.

export const SOUND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['texture', 'instruments', 'rhythm', 'harmony', 'space', 'names'],
  properties: {
    texture: { type: 'string', description: 'The lead sound up close, e.g. "clean electric guitar with a little grit, slightly detuned". 3 to 10 words.' },
    instruments: { type: 'string', description: 'What else plays, and the kind of each: "dry live drums, round picked bass, soft organ". 3 to 12 words.' },
    rhythm: { type: 'string', description: 'Groove and pace: "laid-back half-time, snare behind the beat, sparse kick". 3 to 10 words.' },
    harmony: { type: 'string', description: 'Chords and mood: "warm major sevenths, sunny but sad". 3 to 10 words.' },
    space: { type: 'string', description: 'The room and the mix: "close and dry, small room, a little tape". 3 to 10 words.' },
    names: { type: 'array', items: { type: 'string' }, description: 'Every artist, band, producer, song or album the musician named, as they wrote it and as it is usually spelled. Empty when there are none.' }
  }
} as const

const NAMED = `- When the musician names an artist, a band, a producer, an album, a song or a "type beat", they want that feel. Work from what you know about how that music is made: the usual tempo, where the drums sit, which drum sounds, what the bass does, the chord colours, the main instrument and its texture, how sections build, how much space and dirt there is.`

/** For whoever plans a song. */
export const FEEL_GUIDE = `Getting the feel right:
- Fill in "sound" first. It is the recipe every later step follows, including an AI band that can read nothing else, so name things a listener would actually hear.
${NAMED} Let it decide the tempo, key, swing, instruments, form and mix. When an artist has had several sounds, choose the one that suits the rest of the request and say which in your message.
- It has to be a new song. Never reuse or closely follow a melody, riff, bassline, hook or lyric from an existing recording. Names stay out of the title, the sound, the instruments and the briefs.`

/** For whoever writes notes. */
export const CRAFT = `Play like good session players, not like a demonstration:
- Drums have accents and quiet notes: backbeats near 0.9, ghost notes 0.2 to 0.35, hats that rise and fall. Something changes at the end of every 4 or 8 bars.
- A pitch with a count, such as "hat x3", is struck that many times evenly within its length. Use it for fast hat rolls (x2 to x4 over 1 or 2 steps), triplets (x3 over 4 steps) and build-ups, where the style has them.
- The bass locks to the kick, leaves gaps and leads into chord changes. On sub-808, a note that starts before the last one ends slides to its pitch.
- Voice chords the way hands do: small movements, inversions, colour tones where the style has them, no thick chords below about C3. Guitars pick and strum shapes a hand can reach; they don't play piano chords.
- Every part has a job: a hook, a groove, a bed or an answer. Repeat an idea so it sticks, then vary it. Parts stay out of each other's register, and nothing plays all the time.`

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Take names out of a description, with the words that only led up to them. */
export function withoutNames(text: string, names: readonly string[]): string {
  let out = text
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const n = name.trim()
    if (n.length < 2) continue
    const lead = '(?:(?:very |a lot |much |just )?(?:in the (?:style|vein|spirit) of|reminiscent of|inspired by|similar to|sounds? like|like|à la|a la)\\s+)?'
    out = out.replace(new RegExp(`${lead}(?<![\\p{L}\\p{N}])${escaped(n)}(?:['’]s?)?(?:[- ](?:style|esque|type|inspired|like))?(?![\\p{L}\\p{N}])`, 'giu'), '')
  }
  return out === text ? text : out.replace(/\(\s*\)/g, '').replace(/\s+([,.;:!?])/g, '$1').replace(/([,;:])(?:\s*[,;:])+/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[\s,;:.-]+|[\s,;:-]+$/g, '').trim()
}

export const namesIn = (raw: unknown): string[] => {
  const names = (raw as { names?: unknown } | null)?.names
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string' && !!n.trim()).slice(0, 20) : []
}

/** The recipe as one line, without names. */
export function soundText(raw: unknown): string {
  const r = (raw ?? {}) as Record<string, unknown>
  const names = namesIn(raw)
  const pieces = (['texture', 'instruments', 'rhythm', 'harmony', 'space'] as const)
    .flatMap((k) => (typeof r[k] === 'string' ? [withoutNames((r[k] as string).replace(/\s+/g, ' ').trim(), names).replace(/[.;]+$/, '')] : [])).filter(Boolean)
  return cleanSound(pieces.join(', '))
}

export const cleanSound = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim()
  // Cut between two descriptions, never inside a word.
  return t.length <= MAX_SOUND ? t : t.slice(0, Math.max(t.lastIndexOf(',', MAX_SOUND), t.lastIndexOf(' ', MAX_SOUND) > MAX_SOUND - 30 ? t.lastIndexOf(' ', MAX_SOUND) : 0)).trim()
}

/** Whether a style mentions somebody or something to sound like, which the AI band may not know. */
export const namesSomeone = (text: string) =>
  /\b(?:in the style of|sounds? like|similar to|inspired by|reminiscent of|à la|a la|type beat|vibes? of)\b/i.test(text) || /\b(?:like|as)\s+\p{Lu}/u.test(text) || /\b\p{Lu}[\p{L}.'’]+(?:\s+\p{Lu}[\p{L}.'’]+)*[- ](?:style|type|esque|vibes?)\b/u.test(text)

export interface SoundRequest {
  /** What the musician typed. */
  prompt: string
  /** Tempo, key and instruments of the song it is for, in words. */
  song: string
}

export type SoundResult = { ok: true; sound: string } | { ok: false; error: string }

const SYSTEM = `You describe sounds for Riff, a music studio. The musician says what they want a piece of music to feel like, and you turn that into a short recipe for a band that knows instruments and styles but no names.

${NAMED}
- Name things a listener would hear, plainly. Keep whatever the musician already described, and fit the tempo and key of their song. Describe instruments only: the musician sings.`

/** Turn "like …" into a description. */
export async function describeSound(ai: AiContext, req: SoundRequest): Promise<SoundResult> {
  const res = await callJson(ai, {
    system: SYSTEM, messages: [{ role: 'user', content: `The song: ${req.song}\n\nIt should feel like: ${req.prompt}` }],
    schema: SOUND_SCHEMA as unknown as Record<string, unknown>, effort: 'low'
  })
  if (!res.ok) return res
  const sound = soundText(res.data)
  return sound ? { ok: true, sound } : { ok: false, error: 'No description came back. Try again.' }
}
