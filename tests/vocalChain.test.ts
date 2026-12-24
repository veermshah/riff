import { describe, expect, it } from 'vitest'
import { DeEsser } from '../src/shared/dsp/deesser'
import { fitVoice } from '../src/shared/dsp/fitVoice'
import { Gate, gateAmount, gateThreshold } from '../src/shared/dsp/gate'
import { roomImpulse } from '../src/shared/dsp/reverb'
import { compareTone } from '../src/shared/dsp/balance'
import { random } from '../src/shared/codecs/pcm'
import { FLAT, laneMix, normalizeMix, presetOf, VOCAL_PRESETS } from '../src/shared/mixer'

const SR = 48000
const level = (x: Float32Array, from: number, to: number) => {
  let sum = 0
  for (let i = Math.round(from * SR); i < to * SR; i++) sum += x[i] * x[i]
  return 10 * Math.log10(sum / ((to - from) * SR) + 1e-15)
}
const run = (x: Float32Array, unit: { process(c: Float32Array[]): void }) => {
  const y = x.slice()
  for (let i = 0; i < y.length; i += 128) unit.process([y.subarray(i, i + 128)])
  return y
}
/** Two sung lines with a noisy room before, between and after. */
function singing(room: number, voice: number): Float32Array {
  const rnd = random(4)
  return Float32Array.from({ length: SR * 6 }, (_, i) => {
    const t = i / SR
    const on = (t > 1 && t < 2.5) || (t > 4 && t < 5.5)
    return (rnd() * 2 - 1) * room + (on ? voice * Math.sin(2 * Math.PI * 220 * t) : 0)
  })
}

describe('Gate', () => {
  it('quiets the room between lines and leaves the lines alone', () => {
    const x = singing(0.004, 0.2)
    const gate = new Gate(SR)
    gate.amount = gateAmount(-38)
    const y = run(x, gate)
    expect(level(y, 3.2, 3.9) - level(x, 3.2, 3.9)).toBeLessThan(-20)
    expect(level(y, 1.05, 2.5)).toBeCloseTo(level(x, 1.05, 2.5), 1)
    // Open within a few milliseconds of the first note.
    expect(level(y, 4.003, 4.03) - level(x, 4.003, 4.03)).toBeGreaterThan(-1)
  })
  it('does nothing when it is off', () => {
    const x = singing(0.01, 0.1)
    expect(run(x, new Gate(SR))).toEqual(x)
    expect(gateAmount(gateThreshold(0.4))).toBeCloseTo(0.4)
  })
})

it('DeEsser softens an S and leaves a vowel alone, at any volume', () => {
  const rnd = random(8)
  let [a, b] = [0, 0]
  for (const loud of [0.5, 0.02]) {
    const vowel = Float32Array.from({ length: SR }, (_, i) => loud * (Math.sin(i / 35) + 0.5 * Math.sin(i / 12) + 0.1 * Math.sin(i / 1.2)))
    const ess = Float32Array.from({ length: SR }, () => {
      // Hiss with its weight at the top, like an S.
      const v = rnd() * 2 - 1
      const out = v - 1.2 * a - 0.6 * b
      ;[a, b] = [out, a]
      return out * loud * 0.1
    })
    const make = () => Object.assign(new DeEsser(SR), { amount: 0.6 })
    expect(level(run(vowel, make()), 0.2, 1)).toBeCloseTo(level(vowel, 0.2, 1), 1)
    expect(level(run(ess, make()), 0.2, 1) - level(ess, 0.2, 1)).toBeLessThan(-5)
  }
})

describe('fitVoice', () => {
  it('lifts a shy take and puts the gate between room and voice', () => {
    const { gain, gate } = fitVoice([{ samples: singing(0.0004, 0.03), sampleRate: SR }])
    expect(gain).toBeGreaterThan(12)
    const room = 20 * Math.log10(0.0004) + gain
    const voice = 20 * Math.log10(0.03) + gain
    expect(gateThreshold(gate)).toBeGreaterThan(room + 3)
    expect(gateThreshold(gate)).toBeLessThan(voice - 10)
  })
  it('leaves the gate off when voice and room are too close, or there is nothing to hear', () => {
    expect(fitVoice([{ samples: singing(0.03, 0.1), sampleRate: SR }]).gate).toBe(0)
    expect(fitVoice([{ samples: new Float32Array(SR * 2), sampleRate: SR }])).toEqual({ gain: 0, gate: 0 })
    expect(fitVoice([])).toEqual({ gain: 0, gate: 0 })
  })
})

describe('presets', () => {
  it('are recognised until something is changed, whatever the level', () => {
    for (const p of VOCAL_PRESETS) {
      const lane = { kind: 'vocal' as const, mix: normalizeMix({ ...p.mix, gain: 6, gate: 0.3, pan: 0.2 }) }
      expect(presetOf(laneMix(lane))?.id).toBe(p.id)
      expect(presetOf(laneMix({ ...lane, mix: { ...lane.mix, high: 14 } }))).toBeUndefined()
    }
    expect(presetOf(laneMix({ kind: 'vocal' }))).toBeUndefined()
  })
  it('old songs keep their sound', () => {
    expect(normalizeMix({ comp: 0.5, gate: 'x', deess: 9 })).toEqual({ comp: 0.5, deess: 1 })
    expect([FLAT.gain, FLAT.gate, FLAT.deess, FLAT.highCut]).toEqual([0, 0, 0, 0])
  })
})

it('makes the same room every time', () => {
  const [a, b] = [roomImpulse(44100), roomImpulse(44100)]
  expect(a[0]).toEqual(b[0])
  expect(a[0]).not.toEqual(a[1])
  // About two seconds to fade by 60 dB.
  const at = (t: number) => a[0].slice(t * 44100, t * 44100 + 2000).reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  expect(20 * Math.log10(at(2) / at(0.02))).toBeCloseTo(-60, -1)
})

it('puts a difference in tone into words', () => {
  const t = compareTone({ low: -2, mid: -5, high: -20 }, { low: -6, mid: -5.4, high: -14 })
  expect(t.map((g) => g.text.split('.')[0])).toEqual(['Your lows are 4 dB stronger than in the reference', 'Your middle matches the reference', 'Your highs are 6 dB weaker than in the reference'])
})
