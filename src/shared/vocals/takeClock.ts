import { placesOf, type Take } from '../project'

/**
 * Translates between a take's own seconds and steps of the song. Its pieces
 * may sit apart once sections have been moved; what lies between pieces goes
 * with the nearest one.
 */
export function takeClock(take: Take, stepSec: number) {
  const places = [...placesOf(take)].sort((a, b) => a.offset - b.offset)
  const gap = (x: { offset: number; length: number }, t: number) => Math.max(x.offset - t, t - x.offset - x.length, 0)
  const placeAt = (t: number) => places.reduce((best, x) => (gap(x, t) < gap(best, t) ? x : best))
  return {
    places,
    /** Step of the song a moment in the take is heard at. */
    stepAt: (t: number) => {
      const x = placeAt(t)
      return x.start + (t - x.offset) / stepSec
    },
    /** Whether that moment has a place in the song at all. */
    placed: (t: number) => gap(placeAt(t), t) < 1e-6,
    /** Every multiple of `every` steps inside the take, with its moment. */
    marks: (every: number) => places.flatMap((x) => {
      const out: { step: number; time: number }[] = []
      for (let s = Math.ceil(x.start / every - 1e-6) * every; s <= x.start + x.length / stepSec + 1e-6; s += every) out.push({ step: s, time: x.offset + (s - x.start) * stepSec })
      return out
    })
  }
}
