import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { encodeFlac } from '../src/shared/codecs/flac'
import { Md5 } from '../src/shared/codecs/md5'
import { id3, infoFrame } from '../src/shared/codecs/mp3'
import { quantize, random } from '../src/shared/codecs/pcm'
import { encodeWav } from '../src/renderer/src/lib/wav'

/** Just enough of a FLAC reader to check that what was written comes back. */
function decodeFlac(b: Uint8Array): { rate: number; channels: number[][] } {
  let at = 4
  let bit = 0
  const read = (n: number): number => {
    if (at >= b.length) throw new Error('ran past the end')
    let v = 0
    for (; n > 0; n--) {
      v = v * 2 + ((b[at] >> (7 - bit)) & 1)
      if (++bit === 8) { bit = 0; at++ }
    }
    return v
  }
  const signed = (n: number) => { const v = read(n); return v >= 2 ** (n - 1) ? v - 2 ** n : v }
  expect(String.fromCharCode(...b.slice(0, 4))).toBe('fLaC')
  let last = false
  let [rate, count, bits, total] = [0, 0, 0, 0]
  while (!last) {
    last = read(1) === 1
    const type = read(7)
    const next = read(24) + at
    if (type === 0) {
      read(16); read(16); read(24); read(24)
      rate = read(20); count = read(3) + 1; bits = read(5) + 1; total = read(36)
    }
    at = next
  }
  const channels: number[][] = Array.from({ length: count }, () => [])
  while (channels[0].length < total) {
    expect(read(16)).toBe(0xfff8)
    const [size, , layout] = [read(4), read(4), read(4)]
    read(4)
    for (let x = read(8); x >= 0xc0; x = (x << 1) & 0xff) read(8)
    const n = size === 7 ? read(16) + 1 : 2 ** size
    read(8)
    const subs = Array.from({ length: count }, (_, c) => {
      const wide = bits + ((layout === 8 && c === 1) || (layout === 9 && c === 0) || (layout === 10 && c === 1) ? 1 : 0)
      read(1)
      const type = read(6)
      read(1)
      if (type === 0) return new Array<number>(n).fill(signed(wide))
      if (type === 1) return Array.from({ length: n }, () => signed(wide))
      const order = type >= 32 ? type - 31 : type - 8
      const x = Array.from({ length: order }, () => signed(wide))
      let coefs = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]][order] ?? []
      let shift = 0
      if (type >= 32) {
        const p = read(4) + 1
        shift = read(5)
        coefs = Array.from({ length: order }, () => signed(p))
      }
      const width = read(2) ? 5 : 4
      const parts = 2 ** read(4)
      for (let p = 0; p < parts; p++) {
        const k = read(width)
        for (const end = ((p + 1) * n) / parts; x.length < end;) {
          let q = 0
          while (!read(1)) q++
          const u = q * 2 ** k + read(k)
          const i = x.length
          x.push((u % 2 ? -(u + 1) / 2 : u / 2) + Math.floor(coefs.reduce((a, c, j) => a + c * x[i - 1 - j], 0) / 2 ** shift))
        }
      }
      return x
    })
    if (bit) { bit = 0; at++ }
    read(16)
    for (let i = 0; i < n; i++) {
      let [l, r] = [subs[0][i], subs[1]?.[i]]
      if (layout === 8) r = l - r
      else if (layout === 9) l += r
      else if (layout === 10) {
        const m = l * 2 + (r & 1)
        ;[l, r] = [(m + r) / 2, (m - r) / 2]
      }
      channels[0].push(l)
      channels[1]?.push(r)
    }
  }
  return { rate, channels }
}

const tune = (n: number, level = 0.5) => {
  const rnd = random(5)
  const l = Float32Array.from({ length: n }, (_, i) => level * Math.sin(i / 20) * Math.sin(i / 3000) + 0.01 * rnd())
  return [l, l.map((v, i) => v * 0.8 + 0.1 * Math.sin(i / 7))]
}

describe('encodeFlac', () => {
  it.each([16, 24] as const)('gives back every sample at %i bits', (bits) => {
    const x = quantize(tune(9001), bits)
    const file = encodeFlac(x, 44100, bits, { TITLE: 'Söng' })
    const back = decodeFlac(file)
    expect(back.rate).toBe(44100)
    expect(back.channels[0]).toEqual([...x[0]])
    expect(back.channels[1]).toEqual([...x[1]])
    expect(file.length).toBeLessThan((9001 * 2 * bits) / 8)
    expect(new TextDecoder().decode(file)).toContain('TITLE=Söng')
  })
  it('copes with silence, full-scale noise and a single channel', () => {
    const rnd = random(9)
    for (const x of [new Int32Array(5000), Int32Array.from({ length: 5000 }, () => Math.round((rnd() * 2 - 1) * 8388607)), Int32Array.from({ length: 5000 }, (_, i) => (i % 2 ? 8388607 : -8388608))]) {
      expect(decodeFlac(encodeFlac([x], 48000, 24)).channels[0]).toEqual([...x])
      const y = x.map((v) => -v - 1)
      expect(decodeFlac(encodeFlac([x, y], 48000, 24)).channels[1]).toEqual([...y])
    }
  })
})

it('md5 matches the real thing', () => {
  for (const n of [0, 55, 56, 64, 1000]) {
    const bytes = Uint8Array.from({ length: n }, (_, i) => i * 7)
    const m = new Md5()
    m.update(bytes)
    expect(Buffer.from(m.digest()).toString('hex')).toBe(createHash('md5').update(bytes).digest('hex'))
  }
})

describe('quantize', () => {
  it('keeps very quiet sound alive with dither, and silence silent', () => {
    const x = Float32Array.from({ length: 44100 }, (_, i) => 0.3 / 32768 * Math.sin(i / 10))
    const [plain] = quantize([x], 16, false)
    const [dithered] = quantize([x], 16)
    expect(plain.every((v) => v === 0)).toBe(true)
    const match = dithered.reduce((a, v, i) => a + v * Math.sin(i / 10), 0) / (44100 / 2)
    expect(match).toBeCloseTo(0.3, 1)
    expect(quantize([new Float32Array(100)], 16)[0].every((v) => v === 0)).toBe(true)
  })
})

it('writes 24-bit WAV', () => {
  const v = new DataView(encodeWav([new Float32Array([0.5, -1, 1])], 48000, 24).buffer)
  expect([v.getUint16(34, true), v.getUint32(40, true)]).toEqual([24, 9])
  const at = (i: number) => (v.getUint8(44 + i * 3) | (v.getUint8(45 + i * 3) << 8) | (v.getInt8(46 + i * 3) << 16))
  expect([at(0), at(1), at(2)]).toEqual([0x400000, -0x800000, 0x7fffff])
})

describe('mp3 wrapping', () => {
  it('tags title and artist in any alphabet', () => {
    const t = id3({ title: '夜', artist: 'Ana' })
    expect(String.fromCharCode(...t.slice(0, 3))).toBe('ID3')
    expect(new TextDecoder('utf-16le').decode(t.slice(23, 25))).toBe('夜')
    expect(id3({}).length).toBe(0)
  })
  it('says how much silence to cut', () => {
    const f = infoFrame(Uint8Array.from([0xff, 0xfb, 0xe0, 0x00]), 11, 11 * 1044, 11000)
    expect(f.length).toBe(1044)
    expect(String.fromCharCode(...f.slice(36, 40))).toBe('Info')
    const [a, b, c] = f.slice(36 + 120 + 21, 36 + 120 + 24)
    expect([(a << 4) | (b >> 4), ((b & 15) << 8) | c]).toEqual([576, 11 * 1152 - 576 - 11000])
  })
})
