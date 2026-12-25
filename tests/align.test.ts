import { describe, expect, it } from 'vitest'
import { cutAndSpeed, gridOnsets, matchOnsets, onsetsOf, placeMatch } from '../src/shared/dsp/align'

const SR = 24000

/** Repeatable noise, so a failing test fails the same way every time. */
function noise(seed: number) {
  let s = seed
  return () => {
    s = (s * 16807) % 2147483647
    return (s / 2147483647) * 2 - 1
  }
}

interface Kit { kick: number; snare: number; hat: number; bass: number; pad: number; seed: number; loose?: number }

/** A small band playing `seconds` of a song, with the first beat `late` seconds in. */
function band(seconds: number, bpm: number, late: number, kit: Kit): Float32Array {
  const rnd = noise(kit.seed)
  const out = new Float32Array(Math.round((seconds + 1) * SR))
  const hit = (t: number, length: number, fn: (t: number) => number) => {
    const from = Math.round((t + late + rnd() * (kit.loose ?? 0)) * SR)
    for (let i = 0; i < length * SR; i++) if (from + i >= 0 && from + i < out.length) out[from + i] += fn(i / SR)
  }
  const step = 15 / bpm
  const roots = [55, 65.4, 49, 73.4]
  for (let i = 0; i * step < seconds; i++) {
    const bar = Math.floor(i / 16)
    const s = i % 16
    if (s === 0 || s === 7 || s === 10) hit(i * step, 0.18, (t) => kit.kick * Math.sin(2 * Math.PI * (50 + 60 * Math.exp(-t * 40)) * t) * Math.exp(-t * 18))
    if (s === 4 || s === 12) hit(i * step, 0.2, (t) => kit.snare * (rnd() * 0.7 + Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t * 22))
    if (s % 2 === 0) hit(i * step, 0.05, (t) => kit.hat * rnd() * Math.exp(-t * 90))
    if (s === 0 || s === 6 || s === 8) hit(i * step, 0.4, (t) => kit.bass * Math.sin(2 * Math.PI * roots[bar % 4] * t) * Math.min(1, t * 200) * Math.exp(-t * 4))
    if (s === 0) hit(i * step, 1.6, (t) => kit.pad * (Math.sin(2 * Math.PI * roots[bar % 4] * 4 * t) + Math.sin(2 * Math.PI * roots[bar % 4] * 6 * t)) * Math.min(1, t * 30) * Math.exp(-t))
  }
  for (let i = 0; i < out.length; i++) out[i] += rnd() * 0.004
  return out
}

const RIFF: Kit = { kick: 0.8, snare: 0.5, hat: 0.2, bass: 0.4, pad: 0.12, seed: 3 }
// The same song by other players: another balance, a softer kick, a bit loose.
const MODEL: Kit = { kick: 0.35, snare: 0.3, hat: 0.35, bass: 0.6, pad: 0.3, seed: 77, loose: 0.006 }

describe('lining generated music up with the song', () => {
  it('finds where the song starts to within 10 ms', () => {
    const song = onsetsOf([band(40, 97, 0, RIFF)], SR)
    for (const late of [0, 0.043, -0.12, 0.31]) {
      const m = matchOnsets(song, onsetsOf([band(40, 97, late, MODEL)], SR), 0.5)
      const p = placeMatch(m, 40)
      expect(p.verdict).toBe('on')
      expect(Math.abs(p.trim - late)).toBeLessThan(0.01)
    }
  })

  it('evens out a tempo that is a hair off and warns when it is further off', () => {
    const song = onsetsOf([band(60, 100, 0, RIFF)], SR)
    const slower = matchOnsets(song, onsetsOf([band(60, 99.8, 0.05, MODEL)], SR), 0.5)!
    expect(Math.abs(slower.stretch - 100 / 99.8)).toBeLessThan(0.0003)
    const p = placeMatch(slower, 60)
    expect(p.verdict).toBe('on')
    expect(p.speed).toBeGreaterThan(1.0015)

    const off = matchOnsets(song, onsetsOf([band(60, 98.5, 0.05, MODEL)], SR), 0.5)!
    const q = placeMatch(off, 60)
    expect(q.verdict).toBe('drifts')
    expect(Math.abs(q.drift - 60 * (100 / 98.5 - 1))).toBeLessThan(0.05)
  })

  it('finds the first beat of music that was only told the tempo', () => {
    const grid = gridOnsets(48, 120)
    for (const late of [0.02, 0.4, -0.3]) {
      const p = placeMatch(matchOnsets(grid, onsetsOf([band(48, 120, late, MODEL)], SR), 1), 48, 0.12)
      expect(p.verdict).toBe('on')
      expect(Math.abs(p.trim - late)).toBeLessThan(0.012)
    }
  })

  it('says so when nothing matches', () => {
    const rnd = noise(9)
    let v = 0
    const drone = Float32Array.from({ length: 30 * SR }, () => (v = v * 0.98 + rnd() * 0.02))
    const song = onsetsOf([band(30, 97, 0, RIFF)], SR)
    expect(placeMatch(matchOnsets(song, onsetsOf([drone], SR), 0.5), 30).verdict).toBe('unsure')
    expect(placeMatch(matchOnsets(song, onsetsOf([new Float32Array(30 * SR)], SR), 0.5), 30).verdict).toBe('unsure')
    expect(placeMatch(null, 30).verdict).toBe('unsure')
  })

  it('cuts, pads and resamples cleanly', () => {
    const ramp = Float32Array.from({ length: 100 }, (_, i) => i)
    expect([...cutAndSpeed(ramp, 10, 0.5, 1, 4)]).toEqual([5, 6, 7, 8])
    expect([...cutAndSpeed(ramp, 10, -0.2, 1, 4)]).toEqual([0, 0, 0, 1])
    expect([...cutAndSpeed(ramp, 10, 9.8, 1, 4)]).toEqual([98, 99, 0, 0])
    const tone = Float32Array.from({ length: SR }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / SR))
    const fast = cutAndSpeed(tone, SR, 0.01, 1.002, SR / 2)
    let worst = 0
    for (let i = 100; i < fast.length - 100; i++) worst = Math.max(worst, Math.abs(fast[i] - Math.sin((2 * Math.PI * 1000 * (0.01 * SR + i * 1.002)) / SR)))
    expect(worst).toBeLessThan(0.005)
  })
})
