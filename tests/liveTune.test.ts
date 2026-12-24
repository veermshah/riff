import { describe, expect, it } from 'vitest'
import { emptyProject } from '@shared/project'
import { LiveTuner, type LiveMelody, type LiveTune } from '@shared/vocals/live'
import { findNotes, measureNote } from '@shared/vocals/notes'
import { detectPitch } from '@shared/vocals/pitch'
import { melodyOnClock } from '../src/renderer/src/lib/liveMelody'
import { MAN, WOMAN, sing } from './helpers/voice'

const SR = 48000
const NOTES = [{ midi: 57, dur: 0.6, cents: 35 }, { midi: 60, dur: 0.6, cents: -40, onset: 'm' as const }, { midi: 62, dur: 0.6, cents: 30, onset: 's' as const, gap: 0.05 }]
const man = sing(NOTES.map((n) => ({ ...n, midi: n.midi - 12 })), { sampleRate: SR, ...MAN })
const woman = sing(NOTES.map((n) => ({ ...n, midi: n.midi + 12 })), { sampleRate: SR, ...WOMAN })

function live(x: Float32Array, tune: Partial<LiveTune> = {}, melody: LiveMelody | null = null, from = 0) {
  const t = new LiveTuner(SR)
  t.set({ on: true, scale: { tonic: 0, steps: [0, 2, 4, 5, 7, 9, 11] }, strength: 1, speed: 0, follow: true, ...tune })
  t.setMelody(melody)
  const out = new Float32Array(x.length)
  const block = new Float32Array(128)
  let late = 0
  for (let i = 0; i + 128 <= x.length; i += 128) {
    t.process(x.subarray(i, i + 128), block, from + i)
    out.set(block, i)
    late = Math.max(late, t.added)
  }
  return { out, late }
}
const pitches = (x: Float32Array, like: typeof man) => {
  const heard = findNotes(detectPitch(x, SR))
  return like.notes.map((n) => measureNote(heard, n.from + 0.08, n.to - 0.05).pitch)
}

describe('tuning while singing', () => {
  it.each([['a low man', man, 45], ['a woman', woman, 69]])('puts %s on the note, a few milliseconds late', (_who, s, first) => {
    const { out, late } = live(s.x)
    pitches(out, s).forEach((p, i) => expect(Math.abs(p - first - [0, 3, 5][i])).toBeLessThan(0.05))
    // The interface's own delay comes on top of this.
    expect(late).toBeLessThan(0.012)
    // No jumps where the reader hops.
    const jump = (x: Float32Array) => x.reduce((m, v, i) => (i > 2 ? Math.max(m, Math.abs(v - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3])) : m), 0)
    expect(jump(out)).toBeLessThan(jump(s.x) * 1.2)
  })

  it('knows the note that was meant from the melody, also the second time round', () => {
    // 52.65 is nearer to F than E, but the melody says E.
    const s = sing([{ midi: 64, dur: 0.9, cents: 60 }], { sampleRate: SR, ...WOMAN })
    const melody: LiveMelody = { notes: [{ midi: 52, from: 1000, to: 1000 + s.x.length }], loop: { from: 1000, length: s.x.length } }
    expect(Math.abs(pitches(live(s.x).out, s)[0] - 65)).toBeLessThan(0.05)
    for (const from of [1000, 1000 + s.x.length]) expect(Math.abs(pitches(live(s.x, {}, melody, from).out, s)[0] - 64)).toBeLessThan(0.05)
    expect(Math.abs(pitches(live(s.x, { follow: false }, melody, 1000).out, s)[0] - 65)).toBeLessThan(0.05)
  })

  it('passes everything through untouched when it is off', () => {
    const { out, late } = live(man.x, { on: false })
    expect(late).toBe(0)
    expect(out.subarray(0, 48000)).toEqual(man.x.subarray(0, 48000))
  })

  it('puts the melody on the audio clock', () => {
    const p = emptyProject()
    const song = { ...p, bpm: 120, parts: [{ id: 'v', name: 'Vocal', instrument: 'keys' as const, volume: 1, muted: false, locked: false }], sections: [{ ...p.sections[0], notes: { v: [{ pitch: 'C4', start: 0, length: 4, velocity: 1 }, { pitch: 'E4', start: 16, length: 8, velocity: 1 }] } }] }
    expect(melodyOnClock(song, { range: [16, 32], loop: true }, 10, 1000)).toEqual({ notes: [{ midi: 64, from: 10000, to: 11000 }], loop: { from: 10000, length: 2000 } })
    expect(melodyOnClock(p, { range: [0, 16], loop: false }, 0, 1000)).toBeNull()
  })
})
