import type { VoiceId } from '../song'
import type { GuideLine } from './guide'
import { HEART, MICHAEL, type ModelFile } from './kokoro'

/** Who sings. The names are older than the voices: songs keep them. */
export interface Singer {
  name: string
  about: string
  file: ModelFile
  /** The middle of the voice's comfortable range, MIDI. */
  home: number
  vibrato: number
  robot?: boolean
}

export const CAST: Record<VoiceId, Singer> = {
  aria: { name: 'Aria', about: "A woman's voice", file: HEART, home: 63, vibrato: 30 },
  leo: { name: 'Leo', about: "A man's voice", file: MICHAEL, home: 51, vibrato: 28 },
  robo: { name: 'Robo', about: 'A robot on purpose, with clear words', file: MICHAEL, home: 51, vibrato: 0, robot: true }
}

/** Whole octaves that bring a song closest to where a voice is comfortable. The same for every line. */
export function octaveFor(lines: GuideLine[], voice: VoiceId): number {
  const all = lines.flatMap((l) => l.flatMap((w) => w.syllables.flatMap((s) => s.map((n) => n.midi)))).sort((a, b) => a - b)
  return all.length ? 12 * Math.round((CAST[voice].home - all[all.length >> 1]) / 12) || 0 : 0
}
