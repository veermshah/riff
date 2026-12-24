// Between two samples the real wave can rise above both. This finds how high,
// by working out four points in between.

/** Samples needed on either side of a gap. */
export const REACH = 10
const WIDTH = 2 * REACH

const bessel = (x: number) => {
  let [sum, term] = [1, 1]
  for (let k = 1; k < 30; k++) sum += term *= (x / (2 * k)) ** 2
  return sum
}

/** Weights for the points 1/8, 3/8, 5/8 and 7/8 of the way across. */
const POINTS = [0.125, 0.375, 0.625, 0.875].map((at) => {
  const h = Float64Array.from({ length: WIDTH }, (_, k) => {
    const d = k - (REACH - 1) - at
    const t = Math.PI * d
    return (Math.sin(t) / t) * bessel(6 * Math.sqrt(Math.max(0, 1 - (d / REACH) ** 2)))
  })
  const sum = h.reduce((a, b) => a + b, 0)
  return h.map((v) => v / sum)
})

/** Highest level between sample `i` and the next. `x` must hold REACH - 1 samples before `i` and REACH after. */
export function between(x: Float32Array | Float64Array, i: number): number {
  let m = 0
  const from = i - REACH + 1
  for (let p = 0; p < 4; p++) {
    const h = POINTS[p]
    let v = 0
    for (let k = 0; k < WIDTH; k++) v += h[k] * x[from + k]
    if (v < 0) v = -v
    if (v > m) m = v
  }
  return m
}

/** Highest level the signal really reaches once it is turned back into sound, linear. */
export function truePeak(channels: Float32Array[]): number {
  let m = 0
  for (const x of channels) {
    for (let i = 0; i < x.length; i++) {
      const a = Math.abs(x[i])
      if (a > m) m = a
    }
  }
  const edge = new Float32Array(WIDTH)
  for (const x of channels) {
    for (let i = 0; i < x.length; i++) {
      // Only neighbourhoods that are already loud can hide a higher peak.
      const near = m * 0.6
      if (x[i] < near && x[i] > -near) continue
      for (let g = Math.max(0, i - 1); g <= i; g++) {
        let v: number
        if (g >= REACH && g + REACH < x.length) v = between(x, g)
        else {
          for (let k = 0; k < WIDTH; k++) edge[k] = x[g - REACH + 1 + k] ?? 0
          v = between(edge, REACH - 1)
        }
        if (v > m) m = v
      }
    }
  }
  return m
}
