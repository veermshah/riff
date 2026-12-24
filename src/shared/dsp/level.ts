/** Linear amplitude to decibels, floored so silence stays a number. */
export const toDb = (v: number) => (v <= 1e-6 ? -120 : 20 * Math.log10(v))
export const fromDb = (db: number) => (db <= -120 ? 0 : 10 ** (db / 20))

export function rms(x: Float32Array, from = 0, to = x.length): number {
  let sum = 0
  for (let i = from; i < to; i++) sum += x[i] * x[i]
  return to > from ? Math.sqrt(sum / (to - from)) : 0
}

export function peak(x: Float32Array, from = 0, to = x.length): number {
  let m = 0
  for (let i = from; i < to; i++) if (Math.abs(x[i]) > m) m = Math.abs(x[i])
  return m
}

/** The level a room settles at between sounds: the quiet tenth of short windows. */
export function noiseFloor(x: Float32Array, sampleRate: number): number {
  const win = Math.max(1, Math.round(sampleRate * 0.05))
  const levels: number[] = []
  for (let i = 0; i + win <= x.length; i += win) levels.push(rms(x, i, i + win))
  if (!levels.length) return rms(x)
  levels.sort((a, b) => a - b)
  return levels[Math.floor(levels.length * 0.1)]
}
