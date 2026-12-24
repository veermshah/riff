import type { Scale } from '../theory'

/** Nearest note of the scale to a (fractional) MIDI pitch. */
export function nearestInScale(m: number, scale: Pick<Scale, 'tonic' | 'steps'>): number {
  const base = Math.floor(m) - 12
  let best = Math.round(m)
  let bestDist = Infinity
  for (let n = base; n <= base + 24; n++) {
    const pc = (((n - scale.tonic) % 12) + 12) % 12
    if (!scale.steps.includes(pc)) continue
    const dist = Math.abs(n - m)
    if (dist < bestDist) { bestDist = dist; best = n }
  }
  return best
}
