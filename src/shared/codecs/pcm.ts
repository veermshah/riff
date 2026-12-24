/** Repeatable noise in 0..1, so the same song always makes the same file. */
export function random(seed = 1): () => number {
  let s = seed >>> 0 || 1
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Samples as whole numbers. Dither (a trace of noise) keeps quiet endings
 * smooth at 16 bits, where rounding would otherwise be heard as grit.
 */
export function quantize(channels: Float32Array[], bits: 16 | 24, dither = bits === 16, seed = 1): Int32Array[] {
  const scale = 2 ** (bits - 1)
  return channels.map((x, c) => {
    const rnd = random(seed + c)
    const out = new Int32Array(x.length)
    for (let i = 0; i < x.length; i++) {
      // Digital silence stays silent.
      const v = x[i] * scale + (dither && x[i] !== 0 ? rnd() - rnd() : 0)
      out[i] = v >= scale - 1 ? scale - 1 : v <= -scale ? -scale : Math.round(v)
    }
    return out
  })
}
