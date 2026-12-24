import { describe, expect, it } from 'vitest'
import { Limiter } from '../src/shared/dsp/limiter'
import { Polisher } from '../src/shared/dsp/polish'
import { resample } from '../src/shared/dsp/resample'
import { tonalBalance } from '../src/shared/dsp/balance'
import { truePeak } from '../src/shared/dsp/truePeak'
import { random } from '../src/shared/codecs/pcm'
import { measureLoudness } from '../src/shared/loudness'
import { DEFAULT_MASTER, explainMaster, explainMix, MARGIN, masterMix } from '../src/shared/master'

const SR = 44100
const db = (v: number) => 20 * Math.log10(v)

/** A kick on every beat, a chord, and hiss on the off-beats. */
function band(seconds: number, kick: number, chord: number): Float32Array[] {
  const rnd = random(3)
  const l = Float32Array.from({ length: SR * seconds }, (_, i) => {
    const t = i / SR
    const beat = t % 0.5
    return kick * Math.exp(-beat * 14) * Math.sin(2 * Math.PI * (55 * beat + 5 * (1 - Math.exp(-beat * 30))))
      + chord * (Math.sin(1382 * t) + Math.sin(1741 * t) + Math.sin(2071 * t) + 0.3 * Math.sin(9000 * t))
      + 0.1 * chord * (rnd() * 2 - 1) * Math.exp(-((t + 0.25) % 0.5) * 20)
  })
  return [l, l.map((v, i) => v * 0.9 + 0.02 * Math.sin(i / 13))]
}
const chunks = (x: Float32Array[], size: number, run: (part: Float32Array[]) => void) => {
  for (let i = 0; i < x[0].length; i += size) run(x.map((c) => c.subarray(i, i + size)))
}

describe('Limiter', () => {
  it('only delays what is under the ceiling', () => {
    const x = band(1, 0.2, 0.05)
    const y = x.map((c) => c.slice())
    const l = new Limiter(SR)
    chunks(y, 128, (p) => l.process(p))
    expect(l.deepest).toBe(0)
    for (let i = 5000; i < 5100; i++) expect(y[0][i]).toBeCloseTo(x[0][i - l.delay], 6)
  })
  it('never lets the true peak past the ceiling, in blocks of any size', () => {
    const out = [128, 4410].map((size) => {
      const x = band(3, 2.5, 0.4)
      const l = new Limiter(SR)
      l.set(-1)
      chunks(x, size, (p) => l.process(p))
      return x
    })
    expect(db(truePeak(out[0]))).toBeLessThan(-0.97)
    expect(db(truePeak(out[0]))).toBeGreaterThan(-1.3)
    for (let i = 0; i < SR * 3; i += 97) expect(out[0][0][i]).toBeCloseTo(out[1][0][i], 6)
  })
  it('lets go quickly after a single hit', () => {
    const x = [Float32Array.from({ length: SR }, (_, i) => 0.2 * Math.sin(i / 9) + (i > 10000 && i < 10400 ? 2 : 0))]
    const l = new Limiter(SR, 1)
    chunks(x, 128, (p) => l.process(p))
    const level = (from: number) => x[0].slice(from, from + 2000).reduce((a, v) => Math.max(a, Math.abs(v)), 0)
    expect(db(level(20000) / 0.2)).toBeGreaterThan(-1)
  })
})

describe('masterMix', () => {
  it.each([[0.3, 0.02], [1.5, 0.1], [0.9, 0.3]])('reaches the target and stays under the ceiling (kick %f, chord %f)', (kick, chord) => {
    const x = band(8, kick, chord)
    const r = masterMix(x, SR, DEFAULT_MASTER)
    const heard = measureLoudness(x, SR)
    expect(r.short).toBe(false)
    expect(Math.abs(heard.integrated + 14)).toBeLessThan(0.2)
    expect(heard.truePeak).toBeLessThanOrEqual(-1)
    expect(r.after.integrated).toBeCloseTo(heard.integrated, 2)
    expect(explainMaster(r, DEFAULT_MASTER)[0]).toContain('-14.0 LUFS')
  })
  it('does the same to a mix played live, given its numbers', () => {
    const mix = band(6, 1.5, 0.1)
    const file = mix.map((c) => c.slice())
    const r = masterMix(file, SR, DEFAULT_MASTER)
    const live = mix.map((c) => c.slice())
    const polisher = new Polisher(SR)
    polisher.set(r.polish, true)
    const limiter = new Limiter(SR)
    limiter.set(DEFAULT_MASTER.ceiling - MARGIN)
    chunks(live, 128, (p) => { polisher.process(p); limiter.process(p) })
    for (let i = 1000; i < SR * 5; i += 101) expect(live[0][i + limiter.delay]).toBeCloseTo(file[0][i], 4)
  })
  it('stops and says so when a few hits stand miles above the rest', () => {
    const x = [Float32Array.from({ length: SR * 10 }, (_, i) => 0.001 * Math.sin(i / 9) + (i % 22050 < 300 ? Math.sin(i / 3) : 0))]
    const r = masterMix(x, SR, DEFAULT_MASTER)
    expect(r.short).toBe(true)
    expect(explainMaster(r, DEFAULT_MASTER)[0]).toMatch(/stopped at/)
  })
  it('leaves silence alone', () => {
    const r = masterMix([new Float32Array(SR), new Float32Array(SR)], SR, DEFAULT_MASTER)
    expect(explainMaster(r, DEFAULT_MASTER)).toEqual(['There is no sound to master yet.'])
  })
})

it('explains how far a mix is from Spotify', () => {
  const at = (integrated: number) => explainMix({ integrated, shortTermMax: 0, range: 0, truePeak: 0 })
  expect(at(-20)).toContain('6 dB quieter')
  expect(at(-9)).toContain('5 dB louder')
  expect(at(-14.3)).toContain('already')
})

it('resamples without changing the sound', () => {
  const tone = (sr: number, hz: number) => Float32Array.from({ length: sr }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / sr))
  for (const hz of [100, 5000, 18000]) {
    const y = resample(tone(48000, hz), 48000, 44100)
    const want = tone(44100, hz)
    let err = 0
    for (let i = 1000; i < 43000; i++) err = Math.max(err, Math.abs(y[i] - want[i]))
    expect(db(err / 0.5)).toBeLessThan(-80)
  }
  // Too high for the new rate, so it has to go rather than fold back down.
  const gone = resample(tone(48000, 23500), 48000, 44100).slice(1000, 43000)
  expect(db(Math.max(...gone))).toBeLessThan(-70)
})

it('hears where the weight of a sound is', () => {
  const tone = (hz: number) => Float32Array.from({ length: SR }, (_, i) => Math.sin((2 * Math.PI * hz * i) / SR))
  expect(tonalBalance([tone(60)], SR).low).toBeGreaterThan(-0.2)
  expect(tonalBalance([tone(1000)], SR).mid).toBeGreaterThan(-0.2)
  expect(tonalBalance([tone(10000)], SR).high).toBeGreaterThan(-0.2)
})
