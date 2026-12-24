import { Md5 } from './md5'

// A FLAC writer: each block is predicted from the samples before it, and only
// the (small) differences are stored. Decodes to exactly what went in.

const BLOCK = 4096
const MAX_LPC = 8
const PRECISION = 14
const MAX_PARTITION = 6

class Bits {
  bytes: Uint8Array
  length = 0
  private acc = 0
  private n = 0

  constructor(size: number) {
    this.bytes = new Uint8Array(size)
  }

  /** Make sure this many more bytes fit. */
  room(extra: number) {
    if (this.length + extra <= this.bytes.length) return
    const bigger = new Uint8Array(Math.max(this.length + extra, Math.ceil(this.bytes.length * 1.5)))
    bigger.set(this.bytes.subarray(0, this.length))
    this.bytes = bigger
  }

  /** Up to 24 bits. */
  put(value: number, bits: number) {
    // acc holds under 8 bits between calls, so this never passes 32.
    this.acc = (this.acc << bits) | (value & ((1 << bits) - 1))
    this.n += bits
    while (this.n >= 8) {
      this.n -= 8
      this.bytes[this.length++] = this.acc >>> this.n
    }
    this.acc &= (1 << this.n) - 1
  }

  /** Any width up to 32, two's complement. */
  wide(value: number, bits: number) {
    if (bits > 16) {
      this.put(value >> 16, bits - 16)
      this.put(value, 16)
    } else this.put(value, bits)
  }

  zeros(count: number) {
    for (; count >= 16; count -= 16) this.put(0, 16)
    this.put(0, count)
  }

  align() {
    if (this.n) this.put(0, 8 - this.n)
  }
}

const CRC8 = Uint8Array.from({ length: 256 }, (_, i) => {
  for (let k = 0; k < 8; k++) i = i & 0x80 ? (i << 1) ^ 0x07 : i << 1
  return i
})
const CRC16 = Uint16Array.from({ length: 256 }, (_, i) => {
  i <<= 8
  for (let k = 0; k < 8; k++) i = i & 0x8000 ? (i << 1) ^ 0x8005 : i << 1
  return i
})

interface Rice { method: 0 | 1; order: number; params: number[]; bits: number }

/** How to store the differences: split into parts, each with its own typical size. */
function planRice(res: Int32Array, n: number, warmup: number): Rice {
  let order = 0
  while (order < MAX_PARTITION && n % (2 << order) === 0 && n >> (order + 1) > Math.max(warmup, 16)) order++
  // Sums for the finest split; coarser ones just add neighbours together.
  let sums = new Float64Array(1 << order)
  let counts = new Float64Array(1 << order)
  const size = n >> order
  for (let p = 0, i = warmup; p < sums.length; p++) {
    const end = (p + 1) * size
    counts[p] = end - i
    let sum = 0
    for (; i < end; i++) sum += res[i] < 0 ? -2 * res[i] - 1 : 2 * res[i]
    sums[p] = sum
  }
  let best: Rice | null = null
  for (;;) {
    const params: number[] = []
    let bits = 0
    for (let p = 0; p < sums.length; p++) {
      const mean = sums[p] / (counts[p] || 1)
      const guess = mean > 1 ? Math.floor(Math.log2(mean)) : 0
      let [k, cost] = [0, Infinity]
      for (let t = Math.max(0, guess - 1); t <= Math.min(30, guess + 1); t++) {
        const c = counts[p] * (t + 1) + (sums[p] - counts[p] * (2 ** t - 1) / 2) / 2 ** t
        if (c < cost) [k, cost] = [t, c]
      }
      params.push(k)
      bits += Math.max(cost, counts[p] * (k + 1))
    }
    const method = params.some((k) => k > 14) ? 1 : 0
    bits += params.length * (method ? 5 : 4) + 6
    if (!best || bits < best.bits) best = { method, order, params, bits }
    if (!order) return best
    order--
    const half = sums.length >> 1
    sums = Float64Array.from({ length: half }, (_, i) => sums[2 * i] + sums[2 * i + 1])
    counts = Float64Array.from({ length: half }, (_, i) => counts[2 * i] + counts[2 * i + 1])
  }
}

function writeRice(w: Bits, res: Int32Array, n: number, warmup: number, r: Rice) {
  w.put(r.method, 2)
  w.put(r.order, 4)
  const size = n >> r.order
  let i = warmup
  r.params.forEach((k, p) => {
    w.put(k, r.method ? 5 : 4)
    for (const end = (p + 1) * size; i < end; i++) {
      const u = res[i] < 0 ? -2 * res[i] - 1 : 2 * res[i]
      w.zeros(Math.floor(u / 2 ** k))
      w.put(1, 1)
      if (k > 16) w.put(u >>> 16, k - 16)
      if (k) w.put(u, Math.min(k, 16))
    }
  })
}

const FIXED = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]]

interface Plan { kind: 'constant' | 'verbatim' | 'fixed' | 'lpc'; bits: number; order: number; coefs: number[]; shift: number; rice: Rice | null; res: Int32Array }

function residual(x: Int32Array, n: number, coefs: number[], shift: number, out: Int32Array): boolean {
  const order = coefs.length
  const div = 2 ** shift
  for (let i = order; i < n; i++) {
    let p = 0
    for (let j = 0; j < order; j++) p += coefs[j] * x[i - 1 - j]
    const r = x[i] - Math.floor(p / div)
    if (r > 0x3fffffff || r < -0x3fffffff) return false
    out[i] = r
  }
  return true
}

const windows = new Map<number, Float64Array>()
function taper(n: number): Float64Array {
  let w = windows.get(n)
  if (!w) windows.set(n, (w = Float64Array.from({ length: n }, (_, i) => 1 - ((2 * i) / (n - 1) - 1) ** 2)))
  return w
}

/** Prediction coefficients that suit this block, as whole numbers. */
function predict(x: Int32Array, n: number): { coefs: number[]; shift: number } | null {
  const w = taper(n)
  const y = new Float64Array(n)
  for (let i = 0; i < n; i++) y[i] = x[i] * w[i]
  const r = new Float64Array(MAX_LPC + 1)
  for (let lag = 0; lag <= MAX_LPC; lag++) {
    let sum = 0
    for (let i = lag; i < n; i++) sum += y[i] * y[i - lag]
    r[lag] = sum
  }
  if (r[0] <= 0) return null
  let a: number[] = []
  let err = r[0]
  let best = { cost: Infinity, a }
  for (let m = 1; m <= MAX_LPC; m++) {
    let k = r[m]
    for (let j = 0; j < a.length; j++) k -= a[j] * r[m - 1 - j]
    k /= err
    a = [...a.map((v, j) => v - k * a[a.length - 1 - j]), k]
    err *= 1 - k * k
    if (!(err > 0)) break
    const cost = 0.5 * Math.log2(Math.max(err / n, 0.1)) * (n - m) + m * (PRECISION + 20)
    if (cost < best.cost) best = { cost, a }
  }
  const top = Math.max(...best.a.map(Math.abs))
  if (!(top > 0)) return null
  const shift = Math.min(15, PRECISION - 2 - Math.floor(Math.log2(top)))
  if (shift < 0) return null
  const limit = 2 ** (PRECISION - 1)
  let carry = 0
  const coefs = best.a.map((v) => {
    const exact = v * 2 ** shift + carry
    const q = Math.max(-limit, Math.min(limit - 1, Math.round(exact)))
    carry = exact - q
    return q
  })
  return { coefs, shift }
}

function plan(x: Int32Array, n: number, bps: number): Plan {
  const verbatim: Plan = { kind: 'verbatim', bits: 8 + n * bps, order: 0, coefs: [], shift: 0, rice: null, res: x }
  let same = true
  for (let i = 1; i < n && same; i++) same = x[i] === x[0]
  if (same) return { ...verbatim, kind: 'constant', bits: 8 + bps }
  let best = verbatim
  const consider = (kind: 'fixed' | 'lpc', coefs: number[], shift: number) => {
    const res = new Int32Array(n)
    if (n <= coefs.length || !residual(x, n, coefs, shift, res)) return
    const rice = planRice(res, n, coefs.length)
    const bits = 8 + coefs.length * bps + rice.bits + (kind === 'lpc' ? 9 + coefs.length * PRECISION : 0)
    if (bits < best.bits) best = { kind, bits, order: coefs.length, coefs, shift, rice, res }
  }
  // The simple predictor with the smallest steps left over.
  const sums = [0, 0, 0, 0, 0]
  for (let i = 4; i < n; i++) {
    const a = x[i], b = x[i - 1], c = x[i - 2], d = x[i - 3], e = x[i - 4]
    sums[0] += Math.abs(a)
    sums[1] += Math.abs(a - b)
    sums[2] += Math.abs(a - 2 * b + c)
    sums[3] += Math.abs(a - 3 * b + 3 * c - d)
    sums[4] += Math.abs(a - 4 * b + 6 * c - 4 * d + e)
  }
  consider('fixed', FIXED[sums.indexOf(Math.min(...sums))], 0)
  if (n > 64) {
    const lpc = predict(x, n)
    if (lpc) consider('lpc', lpc.coefs, lpc.shift)
  }
  return best
}

function writeSubframe(w: Bits, x: Int32Array, n: number, bps: number, p: Plan) {
  const code = p.kind === 'constant' ? 0 : p.kind === 'verbatim' ? 1 : p.kind === 'fixed' ? 8 + p.order : 31 + p.order
  w.put(code << 1, 8)
  if (p.kind === 'constant') return w.wide(x[0], bps)
  if (p.kind === 'verbatim') {
    for (let i = 0; i < n; i++) w.wide(x[i], bps)
    return
  }
  for (let i = 0; i < p.order; i++) w.wide(x[i], bps)
  if (p.kind === 'lpc') {
    w.put(PRECISION - 1, 4)
    w.put(p.shift, 5)
    for (const c of p.coefs) w.put(c, PRECISION)
  }
  writeRice(w, p.res, n, p.order, p.rice!)
}

const RATES: Record<number, number> = { 88200: 1, 176400: 2, 192000: 3, 8000: 4, 16000: 5, 22050: 6, 24000: 7, 32000: 8, 44100: 9, 48000: 10, 96000: 11 }

/** The frame number, written the way UTF-8 writes letters. */
function counter(w: Bits, v: number) {
  if (v < 0x80) return w.put(v, 8)
  let extra = 1
  while (v >= 2 ** (5 * extra + 6)) extra++
  w.put(((0xff00 >> (extra + 1)) & 0xff) | (v >> (6 * extra)), 8)
  while (extra--) w.put(0x80 | ((v >> (6 * extra)) & 0x3f), 8)
}

function comments(tags: Record<string, string>): Uint8Array {
  const text = new TextEncoder()
  const list = Object.entries(tags).filter(([, v]) => v).map(([k, v]) => text.encode(`${k}=${v}`))
  const vendor = text.encode('Riff')
  const out = new Uint8Array(8 + vendor.length + list.reduce((a, b) => a + 4 + b.length, 0))
  const v = new DataView(out.buffer)
  v.setUint32(0, vendor.length, true)
  out.set(vendor, 4)
  let at = 4 + vendor.length
  v.setUint32(at, list.length, true)
  at += 4
  for (const c of list) {
    v.setUint32(at, c.length, true)
    out.set(c, at + 4)
    at += 4 + c.length
  }
  return out
}

/** `channels` hold whole numbers of the given width; `tags` are Vorbis names such as TITLE and ARTIST. */
export function encodeFlac(channels: Int32Array[], sampleRate: number, bits: 16 | 24, tags: Record<string, string> = {}, onProgress?: (done: number) => void): Uint8Array {
  const total = channels[0]?.length ?? 0
  const count = channels.length
  const w = new Bits(Math.max(8192, Math.ceil((total * count * bits) / 8 / 1.6)))
  const md5 = new Md5()
  const text = comments(tags)
  w.room(text.length + 64)
  w.bytes.set([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 34], 0)
  const info = 8
  w.length = info + 34
  w.put(0x84, 8)
  w.wide(text.length, 24)
  w.bytes.set(text, w.length)
  w.length += text.length

  const [mid, side] = [new Int32Array(BLOCK), new Int32Array(BLOCK)]
  const raw = new Uint8Array((BLOCK * count * bits) / 8)
  let [smallest, largest] = [Infinity, 0]
  for (let from = 0, frame = 0; from < total; from += BLOCK, frame++) {
    const n = Math.min(BLOCK, total - from)
    const blocks = channels.map((c) => c.subarray(from, from + n))
    let o = 0
    for (let i = 0; i < n; i++) {
      for (const b of blocks) {
        raw[o++] = b[i]
        raw[o++] = b[i] >> 8
        if (bits === 24) raw[o++] = b[i] >> 16
      }
    }
    md5.update(raw, o)

    // Two alike channels are stored as one and the difference.
    let layout = count - 1
    let parts: [Int32Array, number, Plan][] = blocks.map((b) => [b, bits, plan(b, n, bits)])
    if (count === 2) {
      const [l, r] = blocks
      for (let i = 0; i < n; i++) {
        mid[i] = (l[i] + r[i]) >> 1
        side[i] = l[i] - r[i]
      }
      const m = plan(mid, n, bits)
      const s = plan(side, n, bits + 1)
      const [a, b] = [parts[0][2], parts[1][2]]
      const costs = [a.bits + b.bits, a.bits + s.bits, s.bits + b.bits, m.bits + s.bits]
      const pick = costs.indexOf(Math.min(...costs))
      const [M, S]: [Int32Array, number, Plan][] = [[mid, bits, m], [side, bits + 1, s]]
      if (pick) layout = 7 + pick
      if (pick === 1) parts = [parts[0], S]
      if (pick === 2) parts = [S, parts[1]]
      if (pick === 3) parts = [M, S]
    }

    w.room(Math.ceil(parts.reduce((a, p) => a + p[2].bits, 0) / 8) * 2 + 64)
    const start = w.length
    w.put(0xfff8, 16)
    w.put(n === BLOCK ? 12 : 7, 4)
    w.put(RATES[sampleRate] ?? 0, 4)
    w.put(layout, 4)
    w.put(bits === 16 ? 4 : 6, 3)
    w.put(0, 1)
    counter(w, frame)
    if (n !== BLOCK) w.put(n - 1, 16)
    let crc = 0
    for (let i = start; i < w.length; i++) crc = CRC8[crc ^ w.bytes[i]]
    w.put(crc, 8)
    for (const [x, bps, p] of parts) writeSubframe(w, x, n, bps, p)
    w.align()
    crc = 0
    for (let i = start; i < w.length; i++) crc = ((crc << 8) & 0xffff) ^ CRC16[(crc >> 8) ^ w.bytes[i]]
    w.put(crc, 16)
    smallest = Math.min(smallest, w.length - start)
    largest = Math.max(largest, w.length - start)
    if (frame % 64 === 63) onProgress?.((from + n) / total)
  }

  const s = new DataView(w.bytes.buffer, info, 34)
  s.setUint16(0, BLOCK)
  s.setUint16(2, BLOCK)
  const size24 = (at: number, v: number) => { s.setUint8(at, v >> 16); s.setUint16(at + 1, v & 0xffff) }
  size24(4, Number.isFinite(smallest) ? smallest : 0)
  size24(7, largest)
  // 20 bits of rate, 3 of channels, 5 of width, 36 of length.
  s.setUint32(10, ((sampleRate << 12) | ((count - 1) << 9) | ((bits - 1) << 4) | Math.floor(total / 2 ** 32)) >>> 0)
  s.setUint32(14, total >>> 0)
  w.bytes.set(md5.digest(), info + 18)
  return w.bytes.slice(0, w.length)
}
