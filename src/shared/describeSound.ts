import { callJson, type AiContext } from './claude'
import { NAMED, SOUND_SCHEMA, soundText } from './style'
import { studyText, type Study } from './study'
import { studyMusic } from './studyMusic'

export interface SoundRequest {
  /** What the musician typed. */
  prompt: string
  /** Tempo, key and instruments of the song it is for, in words. */
  song: string
  /** What was looked up for this song before. */
  study?: Study
}

export type SoundResult = { ok: true; sound: string; study?: Study } | { ok: false; error: string }

const SYSTEM = `You describe sounds for Riff, a music studio. The musician says what they want a piece of music to feel like, and you turn that into a short recipe for a band that knows instruments and styles but no names.

${NAMED}
- Name things a listener would hear, plainly. Keep whatever the musician already described, and fit the tempo and key of their song. Describe instruments only: the musician sings.`

/** Turn "like …" into a description. */
export async function describeSound(ai: AiContext, req: SoundRequest, stage: (text: string) => void = () => {}): Promise<SoundResult> {
  stage('Looking up the music you named')
  const study = (await studyMusic(ai, req.prompt).catch(() => undefined)) ?? req.study
  stage('Describing it')
  const res = await callJson(ai, {
    system: SYSTEM, messages: [{ role: 'user', content: `The song: ${req.song}${study ? `\n\n${studyText(study)}` : ''}\n\nIt should feel like: ${req.prompt}` }],
    schema: SOUND_SCHEMA as unknown as Record<string, unknown>, effort: 'low'
  })
  if (!res.ok) return res
  const sound = soundText(res.data)
  return sound ? { ok: true, sound, ...(study ? { study } : {}) } : { ok: false, error: 'No description came back. Try again.' }
}
