import { balanced } from '@shared/finish'
import { layout, type Project } from '@shared/project'
import { STEPS_PER_BAR } from '@shared/song'
import { audioJob, type Control } from './audioJobs'
import { renderMix } from './render'

const NO_AUDIO: ReadonlyMap<string, AudioBuffer> = new Map()

/** Loudest eight bars or fewer of an instrument: enough to know its level, quick to render. */
function busiest(p: Project, part: string): [number, number] | null {
  let best: [number, number] | null = null
  let most = 0
  for (const { section, from, to } of layout(p)) {
    const notes = section.notes[part] ?? []
    const until = Math.min(to, from + 8 * STEPS_PER_BAR)
    const weight = notes.filter((n) => n.start < until - from).reduce((sum, n) => sum + n.velocity * Math.sqrt(n.length), 0) / (until - from)
    if (weight > most) [most, best] = [weight, [from, until]]
  }
  return best
}

/** Play each instrument alone, measure it, and set the levels of `which` from that. */
export async function balanceLevels(p: Project, which: string[] = p.parts.map((x) => x.id), { signal, onProgress }: Control = {}): Promise<Project> {
  const loud = new Map<string, number>()
  const heard = p.parts.flatMap((x) => {
    const range = busiest(p, x.id)
    return range ? [{ x, range }] : []
  })
  for (const [i, { x, range }] of heard.entries()) {
    const { gain: _g, ...mix } = x.mix ?? {}
    const open: Project = { ...p, bandMuted: false, parts: p.parts.map((o) => (o.id === x.id ? { ...x, volume: 1, muted: false, mix } : o)) }
    const { channels, sampleRate } = await renderMix(open, NO_AUDIO, { only: [x.id], range, tail: 0.2, dry: true, signal })
    const { loudness } = await audioJob('measure', { channels, sampleRate }, true, { signal })
    loud.set(x.id, loudness.integrated)
    onProgress?.((i + 1) / heard.length)
  }
  return balanced(p, loud, which)
}
