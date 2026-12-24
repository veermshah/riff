import { flatten, stepSeconds, type Project } from '@shared/project'
import { pitchToMidi } from '@shared/song'
import type { LiveMelody } from '@shared/vocals/live'
import { vocalMelody } from '@shared/vocals/tune'

/** The part of the melody about to be sung, in audio-clock frames, so live tuning knows which note is meant. */
export function melodyOnClock(p: Project, { range, loop }: { range: [number, number]; loop: boolean }, sung: number, sampleRate: number): LiveMelody | null {
  const stepSec = stepSeconds(p.bpm)
  const frame = (step: number) => (sung + (step - range[0]) * stepSec) * sampleRate
  const notes = vocalMelody(flatten(p))
    .filter((n) => n.start < range[1] && n.start + n.length > range[0])
    .map((n) => ({ midi: pitchToMidi(n.pitch)!, from: frame(n.start), to: frame(n.start + n.length) }))
  return notes.length ? { notes, ...(loop ? { loop: { from: frame(range[0]), length: frame(range[1]) - frame(range[0]) } } : {}) } : null
}
