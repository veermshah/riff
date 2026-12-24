// Second-order filters, a0 = 1, and a cheap way to run them.

export interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

type Shape = 'lowpass' | 'highpass' | 'lowshelf' | 'highshelf'

/** The usual cookbook filters. `gain` (dB) only matters to shelves. */
export function biquad(shape: Shape, hz: number, sampleRate: number, { q = Math.SQRT1_2, gain = 0 } = {}): Biquad {
  const w = (2 * Math.PI * Math.min(hz, sampleRate * 0.49)) / sampleRate
  const cos = Math.cos(w)
  const alpha = Math.sin(w) / (2 * q)
  const norm = (b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Biquad => ({ b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 })
  if (shape === 'lowpass') return norm((1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha)
  if (shape === 'highpass') return norm((1 + cos) / 2, -1 - cos, (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha)
  const A = 10 ** (gain / 40)
  const k = 2 * Math.sqrt(A) * alpha
  const s = shape === 'lowshelf' ? 1 : -1
  return norm(
    A * (A + 1 - s * (A - 1) * cos + k), 2 * s * A * (A - 1 - s * (A + 1) * cos), A * (A + 1 - s * (A - 1) * cos - k),
    A + 1 + s * (A - 1) * cos + k, -2 * s * (A - 1 + s * (A + 1) * cos), A + 1 + s * (A - 1) * cos - k
  )
}

/** One filter on one channel, remembering where it was between blocks. */
export class Filter {
  private z1 = 0
  private z2 = 0
  constructor(public c: Biquad) {}

  next(x: number): number {
    const { c } = this
    const y = c.b0 * x + this.z1
    this.z1 = c.b1 * x - c.a1 * y + this.z2
    this.z2 = c.b2 * x - c.a2 * y
    return y
  }

  run(x: Float32Array, n = x.length) {
    const { b0, b1, b2, a1, a2 } = this.c
    let { z1, z2 } = this
    for (let i = 0; i < n; i++) {
      const v = x[i]
      const y = b0 * v + z1
      z1 = b1 * v - a1 * y + z2
      z2 = b2 * v - a2 * y
      x[i] = y
    }
    // Fading to nothing must not slow the processor down.
    this.z1 = Math.abs(z1) < 1e-20 ? 0 : z1
    this.z2 = Math.abs(z2) < 1e-20 ? 0 : z2
  }
}
