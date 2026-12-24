import { random } from '../codecs/pcm'

/**
 * The sound of the room every channel can send to: noise that dies away. Made
 * the same way each time, so an export has exactly the reverb you heard.
 */
export function roomImpulse(sampleRate: number, seconds = 3.5): [Float32Array, Float32Array] {
  const n = Math.round(sampleRate * (seconds + 0.01))
  const start = Math.round(sampleRate * 0.01)
  const fade = Math.exp(-1 / (0.284 * sampleRate))
  const side = (seed: number) => {
    const rnd = random(seed)
    const x = new Float32Array(n)
    for (let i = start, g = 1; i < n; i++, g *= fade) x[i] = (rnd() * 2 - 1) * g
    return x
  }
  return [side(11), side(23)]
}
