// What a take's processed sound is made from. The recipe is kept next to the
// sound, so it is always clear whether the two still belong together: after a
// slider, an undo, a rewritten melody or a new key.

import { flatten, guideFor, stepSeconds, type Project, type Take } from '../project'
import { fullTune } from '../song'
import { leavesAlone, vocalMelody, type TuneContext } from './tune'

/** The melody and key a take is held against, wherever its parts are in the song now. */
export function contextFor(p: Project, take: Take, melody = vocalMelody(flatten(p))): Omit<TuneContext, 'sampleRate'> {
  return { key: p.key, guide: guideFor(p, take, melody, []), early: stepSeconds(p.bpm) }
}

/** The recipe of a take that is heard exactly as it was recorded. */
export const AS_RECORDED = 'raw'

/** Same recipe, same sound. Null for sound that isn't made from a recording (imports, sung by the computer). */
export function recipeFor(p: Project, take: Take, melody = vocalMelody(flatten(p))): string | null {
  if (take.kind === 'derived') {
    const source = p.lanes.flatMap((l) => l.takes).find((t) => t.id === take.from?.take)
    return source ? `${take.from!.part}:${ingredients(p, source, melody)}` : null
  }
  if (take.kind !== 'recorded') return null
  return leavesAlone(take.tune, take.edits) ? AS_RECORDED : ingredients(p, take, melody)
}

const ms = (t: number) => Math.round(t * 1000)

function ingredients(p: Project, take: Take, melody: ReturnType<typeof vocalMelody>): string {
  const t = fullTune(take.tune)
  const c = contextFor(p, take, melody)
  return JSON.stringify([
    [t.on, t.strength, t.speed, t.humanize, t.vibrato, t.formant], t.notes ?? c.key, take.edits ?? 0,
    // The melody only matters to takes that follow it, the key also where the melody rests.
    t.followMelody ? [c.key, ms(c.early), c.guide.map((g) => [g.midi, ms(g.from), ms(g.to)])] : 0,
    take.from?.part ?? 0
  ])
}

export type Verdict = 'fits' | 'adopt' | 'make'

/**
 * What to do about a take. `madeWith` is what its stored sound was made with;
 * undefined when nothing was written down, as in songs from older versions,
 * whose sound stays as it is until something about it changes.
 */
export function judge(recipe: string | null, madeWith: string | undefined, hasSound: boolean): Verdict {
  if (recipe === null || recipe === madeWith) return 'fits'
  return madeWith === undefined && hasSound ? 'adopt' : 'make'
}
