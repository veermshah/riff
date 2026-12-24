import * as Tone from 'tone'
import { random } from '@shared/codecs/pcm'
import type { Note } from '@shared/song'

/** Run something with chance taken out of it. */
function without<T>(seed: number, run: () => T): T {
  const usual = Math.random
  Math.random = random(seed)
  try { return run() } finally { Math.random = usual }
}

let primed = false

/** Tone makes its noise the first time a drum needs it. Make it now, and the same every time. */
export function primeNoise() {
  if (primed) return
  primed = true
  without(7, () => {
    for (const type of ['white', 'pink'] as const) {
      const n = new Tone.Noise({ type, volume: -Infinity })
      n.start(0)
      n.dispose()
    }
  })
}

/**
 * Noise in the drum synths starts at a random point. Fixing that point for
 * each note makes every export the same, and stems add up to the mix.
 */
export function repeatable(part: string, note: Note, time: number, play: () => void) {
  let seed = Math.round(time * 1000)
  for (const c of `${part}${note.pitch}`) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619)
  without(seed, play)
}
