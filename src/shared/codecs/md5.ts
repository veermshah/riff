// MD5, which FLAC files carry so players can tell when one is damaged.

const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
const K = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0)

export class Md5 {
  private h = new Int32Array([0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476])
  private block = new Uint8Array(64)
  private words = new Int32Array(16)
  private fill = 0
  private length = 0

  update(bytes: Uint8Array, count = bytes.length) {
    this.length += count
    let at = 0
    while (at < count) {
      const n = Math.min(64 - this.fill, count - at)
      this.block.set(bytes.subarray(at, at + n), this.fill)
      this.fill += n
      at += n
      if (this.fill === 64) this.round()
    }
  }

  digest(): Uint8Array {
    const bits = this.length * 8
    const pad = new Uint8Array(((this.fill < 56 ? 56 : 120) - this.fill) + 8)
    pad[0] = 0x80
    const v = new DataView(pad.buffer)
    v.setUint32(pad.length - 8, bits >>> 0, true)
    v.setUint32(pad.length - 4, Math.floor(bits / 4294967296), true)
    this.update(pad)
    const out = new DataView(new ArrayBuffer(16))
    this.h.forEach((x, i) => out.setInt32(i * 4, x, true))
    return new Uint8Array(out.buffer)
  }

  private round() {
    const { block: b, words: w, h } = this
    for (let i = 0; i < 16; i++) w[i] = b[i * 4] | (b[i * 4 + 1] << 8) | (b[i * 4 + 2] << 16) | (b[i * 4 + 3] << 24)
    let [a, x, c, d] = h
    for (let i = 0; i < 64; i++) {
      const r = i >> 4
      const f = r === 0 ? (x & c) | (~x & d) : r === 1 ? (d & x) | (~d & c) : r === 2 ? x ^ c ^ d : c ^ (x | ~d)
      const g = r === 0 ? i : r === 1 ? (5 * i + 1) & 15 : r === 2 ? (3 * i + 5) & 15 : (7 * i) & 15
      const t = (a + f + K[i] + w[g]) | 0
      const s = S[r * 4 + (i & 3)]
      a = d
      d = c
      c = x
      x = (x + ((t << s) | (t >>> (32 - s)))) | 0
    }
    h[0] += a
    h[1] += x
    h[2] += c
    h[3] += d
    this.fill = 0
  }
}
