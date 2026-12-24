// Changing the sample rate without adding anything that wasn't there. Browsers
// draw straight lines between samples, which dulls and roughens the top end.

const HALF = 48

const bessel = (x: number) => {
  let [sum, term] = [1, 1]
  for (let k = 1; k < 40; k++) sum += term *= (x / (2 * k)) ** 2
  return sum
}
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

/** Weights for every position an output sample can have between two input samples. */
function table(up: number, down: number): Float32Array[] {
  // Keep everything both rates can hold; below that when going down.
  const cutoff = Math.min(1, up / down) * 0.965
  const edge = bessel(9)
  return Array.from({ length: up }, (_, p) => {
    const at = p / up
    const h = Float32Array.from({ length: 2 * HALF }, (_, k) => {
      const d = k - (HALF - 1) - at
      const t = Math.PI * d * cutoff
      return (Math.abs(t) < 1e-9 ? 1 : Math.sin(t) / t) * (bessel(9 * Math.sqrt(Math.max(0, 1 - (d / HALF) ** 2))) / edge)
    })
    const sum = h.reduce((a, b) => a + b, 0)
    return h.map((v) => v / sum)
  })
}

export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return x
  const g = gcd(from, to)
  const up = to / g
  const down = from / g
  const weights = table(up, down)
  const out = new Float32Array(Math.round((x.length * to) / from))
  const edge = new Float32Array(2 * HALF)
  let base = 0
  let phase = 0
  for (let i = 0; i < out.length; i++) {
    const h = weights[phase]
    let src = x
    let start = base - HALF + 1
    if (start < 0 || base + HALF >= x.length) {
      for (let k = 0; k < edge.length; k++) edge[k] = x[start + k] ?? 0
      src = edge
      start = 0
    }
    let v = 0
    for (let k = 0; k < 2 * HALF; k++) v += h[k] * src[start + k]
    out[i] = v
    phase += down
    base += Math.floor(phase / up)
    phase %= up
  }
  return out
}
