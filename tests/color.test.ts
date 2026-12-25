import { describe, expect, it } from 'vitest'
import { Drive, Tape, Width } from '../src/shared/dsp/color'

const RATE = 48000
const sine = (hz: number, level: number, seconds = 0.5) => Float32Array.from({ length: RATE * seconds }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / RATE))
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length)
const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-9))
/** Level of one frequency. */
const tone = (x: Float32Array, hz: number) => {
  let [a, b] = [0, 0]
  for (let i = 0; i < x.length; i++) {
    a += x[i] * Math.cos((2 * Math.PI * hz * i) / RATE)
    b += x[i] * Math.sin((2 * Math.PI * hz * i) / RATE)
  }
  return (2 * Math.hypot(a, b)) / x.length
}
const inBlocks = (channels: Float32Array[], run: (block: Float32Array[], from: number) => void) => {
  for (let i = 0; i < channels[0].length; i += 128) run(channels.map((c) => c.subarray(i, i + 128)), i / RATE)
  return channels
}

describe('Drive', () => {
  const driven = (amount: number, x: Float32Array) => {
    const d = new Drive(RATE)
    d.amount = amount
    return inBlocks([x, x.slice()], (b) => d.process(b))[0]
  }
  it('is off at zero', () => expect(driven(0, sine(200, 0.3))).toEqual(sine(200, 0.3)))
  it('adds overtones, more the further it is turned, at about the same level', () => {
    const overtones = [0.15, 0.4, 1].map((a) => {
      const y = driven(a, sine(200, 0.3)).subarray(RATE / 10)
      expect(Math.abs(db(rms(y)) - db(rms(sine(200, 0.3))))).toBeLessThan(3)
      return db(tone(y, 600) / tone(y, 200))
    })
    expect(overtones[0]).toBeLessThan(overtones[1])
    expect(overtones[1]).toBeLessThan(overtones[2])
    expect(overtones[2]).toBeGreaterThan(-15)
  })
  it('does not fold overtones back below the note', () => {
    // The third harmonic of 9 kHz is past the top of the file; it would land on 21 kHz, and the fifth on 3 kHz.
    const y = driven(1, sine(9000, 0.4)).subarray(RATE / 10)
    expect(db(tone(y, 3000) / tone(y, 9000))).toBeLessThan(-28)
  })
  it('leaves no offset behind and stays finite', () => {
    const y = driven(1, sine(80, 1))
    expect(Math.abs(y.subarray(RATE / 4).reduce((s, v) => s + v, 0) / (RATE / 4))).toBeLessThan(0.01)
    expect(y.every(Number.isFinite)).toBe(true)
  })
})

describe('Width and Tape', () => {
  it('spreads a sound from the middle to both sides and still adds up in mono', () => {
    const w = new Width(RATE)
    w.amount = 1
    const [l, r] = inBlocks([sine(440, 0.3), sine(440, 0.3)], (b, t) => w.process(b, t))
    const side = l.map((v, i) => (v - r[i]) / 2)
    const mid = l.map((v, i) => (v + r[i]) / 2)
    expect(db(rms(side) / rms(mid))).toBeGreaterThan(-20)
    expect(rms(mid)).toBeGreaterThan(rms(sine(440, 0.3)) * 0.4)
  })
  it('drifts in pitch by less than a tenth of a tone and dulls the top', () => {
    const t = new Tape(RATE)
    t.amount = 1
    const y = inBlocks([sine(1000, 0.3, 3), sine(1000, 0.3, 3)], (b, at) => t.process(b, at))[0]
    const cross: number[] = []
    for (let i = 1; i < y.length; i++) if (y[i - 1] < 0 && y[i] >= 0) cross.push(i - y[i] / (y[i] - y[i - 1]))
    const cents = cross.slice(41).map((c, i) => 1200 * Math.log2((40 * RATE) / (c - cross[i + 1]) / 1000))
    const most = Math.max(...cents.map(Math.abs))
    expect(most).toBeGreaterThan(4)
    expect(most).toBeLessThan(20)
    const top = new Tape(RATE)
    top.amount = 1
    expect(db(rms(inBlocks([sine(12000, 0.3), sine(12000, 0.3)], (b, at) => top.process(b, at))[0]) / rms(sine(12000, 0.3)))).toBeLessThan(-5)
  })
  it('sounds the same whatever size the blocks are', () => {
    const run = (size: number) => {
      const [w, t] = [new Width(RATE), new Tape(RATE)]
      w.amount = t.amount = 0.6
      const x = [sine(300, 0.3, 0.1), sine(300, 0.3, 0.1)]
      for (let i = 0; i < x[0].length; i += size) {
        const b = x.map((c) => c.subarray(i, i + size))
        t.process(b, i / RATE)
        w.process(b, i / RATE)
      }
      return x[0]
    }
    const [a, b] = [run(128), run(300)]
    expect(Math.max(...a.map((v, i) => Math.abs(v - b[i])))).toBeLessThan(1e-5)
  })
})
