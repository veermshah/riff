import { describe, expect, it } from 'vitest'
import { measureLatency, testSweep } from '../src/shared/dsp/latency'
import { noiseFloor, toDb } from '../src/shared/dsp/level'
import { Compressor } from '../src/shared/dsp/compressor'
import { measureLoudness } from '../src/shared/loudness'
import { timeLyrics } from '../src/shared/lyricTiming'
import { addSection, cloneProject, emptyProject, layout, newLane, newSection, repeatSlot, updateSection, type Take } from '../src/shared/project'
import { DEFAULT_TUNE } from '../src/shared/song'

// Repeatable noise.
function noise(seed = 1) {
  let s = seed
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1
}

describe('measureLatency', () => {
  const sr = 48000
  const times = [0.2, 0.65, 1.1, 1.55, 2, 2.45, 2.9, 3.35]
  const heard = (delay: (i: number) => number, gain: number, hiss: number) => {
    const out = new Float32Array(sr * 5)
    const sweep = testSweep(sr)
    times.forEach((t, i) => sweep.forEach((v, j) => { out[Math.round((t + delay(i)) * sr) + j] += v * gain }))
    const n = noise()
    for (let i = 0; i < out.length; i++) out[i] += n() * hiss
    return out
  }
  it('finds a quiet, noisy, inverted test sound to the sample', () => {
    const r = measureLatency(heard(() => 0.0432, -0.05, 0.004), sr, times)
    expect(r.ok && Math.abs(r.seconds - 0.0432)).toBeLessThan(1 / sr)
  })
  it('says so when it hears nothing', () => {
    expect(measureLatency(heard(() => 0.04, 0, 0.01), sr, times)).toEqual({ ok: false, reason: 'not-heard' })
  })
  it('says so when the delay keeps changing', () => {
    expect(measureLatency(heard((i) => 0.03 + i * 0.012, 0.3, 0.001), sr, times)).toEqual({ ok: false, reason: 'unsteady' })
  })
})

it('measures the room between sounds, not the sounds', () => {
  const n = noise(7)
  const x = Float32Array.from({ length: 48000 * 3 }, (_, i) => n() * 0.001 + (i % 48000 < 9000 ? 0.4 * Math.sin(i / 20) : 0))
  expect(toDb(noiseFloor(x, 48000))).toBeCloseTo(toDb(0.001 / Math.sqrt(3)), 0)
})

describe('Compressor', () => {
  const level = (x: Float32Array) => Math.sqrt(x.slice(24000).reduce((a, v) => a + v * v, 0) / (x.length - 24000))
  const run = (amount: number, gain: number) => {
    const c = new Compressor(48000)
    c.amount = amount
    const x = Float32Array.from({ length: 48000 }, (_, i) => gain * Math.sin(i / 8))
    for (let i = 0; i < x.length; i += 128) c.process([x.subarray(i, i + 128)])
    return level(x)
  }
  it('brings loud and quiet closer together, and does nothing at zero', () => {
    expect(run(0.7, 0.8) / run(0.7, 0.08)).toBeLessThan(7)
    expect(run(0, 0.5)).toBeCloseTo(0.5 / Math.SQRT2, 3)
  })
})

describe('measureLoudness', () => {
  // EBU Tech 3341: a stereo 1 kHz tone at -23 dBFS reads -23 LUFS.
  const tone = (db: number, seconds: number, sr = 48000) => Float32Array.from({ length: sr * seconds }, (_, i) => 10 ** (db / 20) * Math.sin((2 * Math.PI * 1000 * i) / sr))
  it('reads the reference tone at any sample rate', () => {
    for (const sr of [44100, 48000, 96000]) {
      const x = tone(-23, 5, sr)
      expect(measureLoudness([x, x], sr).integrated).toBeCloseTo(-23, 1)
    }
  })
  it('ignores silence and much quieter parts', () => {
    const x = new Float32Array(48000 * 12)
    x.set(tone(-23, 5))
    x.set(tone(-50, 5), 48000 * 7)
    expect(measureLoudness([x, x], 48000).integrated).toBeCloseTo(-23, 0)
  })
  it('finds peaks between the samples', () => {
    const x = Float32Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin((Math.PI / 2) * i + Math.PI / 4))
    expect(measureLoudness([x], 48000).truePeak).toBeCloseTo(-6, 0)
    expect(measureLoudness([new Float32Array(48000)], 48000).integrated).toBe(-Infinity)
  })
})

describe('timeLyrics', () => {
  it('puts each block in its section, wherever that section plays', () => {
    let p = emptyProject()
    p = updateSection(p, p.sections[0].id, { name: 'Verse', bars: 4 })
    p = addSection(p, newSection('Chorus', 8))
    p = repeatSlot(p, p.slots[1].id)
    p = { ...p, lyrics: '[Verse]\none two three\nfour five\n\n[Chorus]\nla la la' }
    const lines = timeLyrics(p)
    const at = layout(p)
    expect(lines.map((l) => l.text)).toEqual(['one two three', 'four five', 'la la la', 'la la la'])
    for (const l of lines) {
      const slot = at.find((s) => s.slot.id === l.slot)!
      expect(l.from).toBeGreaterThanOrEqual(slot.from)
      expect(l.to).toBeLessThanOrEqual(slot.to)
      expect(l.to).toBeGreaterThan(l.from)
    }
  })
})

it('copies a song with new ids for its recordings', () => {
  const take: Take = { id: 'v1', name: 'Take 1', kind: 'recorded', start: 0, duration: 3, tune: { ...DEFAULT_TUNE } }
  const p = { ...emptyProject(), lanes: [{ ...newLane('Vocal', 'vocal'), takes: [take], clips: [{ id: 'c', take: 'v1', start: 0, offset: 0, length: 3 }] }] }
  const { project, takes } = cloneProject(p)
  const id = takes.get('v1')!
  expect(id).not.toBe('v1')
  expect(project.id).not.toBe(p.id)
  expect(project.lanes[0].takes[0].id).toBe(id)
  expect(project.lanes[0].clips[0].take).toBe(id)
})
