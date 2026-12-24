import { describe, expect, it } from 'vitest'
import { detectPitch, hzToMidi } from '@shared/vocals/pitch'
import { findNotes } from '@shared/vocals/notes'
import { MAN, WOMAN, sing, type Sung, type TestNote } from './helpers/voice'

const SR = 48000

/** A phrase with everything a tuner has to cope with: scoops, vibrato, drift, consonants and slurs. */
const PHRASE: TestNote[] = [
  { midi: 57, dur: 0.5, vowel: 'a', cents: 30, onset: 't', scoop: 150 }, { midi: 59, dur: 0.45, vowel: 'e', cents: -35, onset: 'm' },
  { midi: 60, dur: 1.1, vowel: 'o', cents: 25, vibrato: [5.5, 50] }, { midi: 57, dur: 0.5, vowel: 'i', onset: 's', gap: 0.1, cents: -40 },
  { midi: 55, dur: 0.9, vowel: 'u', onset: 'l', drift: 30, cents: 20 }, { midi: 64, dur: 0.5, vowel: 'a', onset: 'k', cents: -20 }, { midi: 62, dur: 0.9, vowel: 'e', onset: 'z', vibrato: [6, 60], cents: -30 }
]
const higher = (notes: TestNote[], by: number) => notes.map((n) => ({ ...n, midi: n.midi + by }))
const man = sing(higher(PHRASE, -7), { sampleRate: SR, ...MAN })
const woman = sing(higher(PHRASE, 8), { sampleRate: SR, ...WOMAN })

const quantile = (list: number[], q: number) => [...list].sort((a, b) => a - b)[Math.floor(list.length * q)]

function tracked(s: Sung) {
  const t = detectPitch(s.x, SR)
  let sung = 0, missed = 0, octaves = 0, quiet = 0, invented = 0
  const cents: number[] = []
  t.f0.forEach((hz, i) => {
    const p = s.pitch[Math.round((t.offset + i * t.hop) * SR)]
    if (Number.isNaN(p)) { quiet++; if (hz) invented++; return }
    sung++
    if (!hz) { missed++; return }
    const off = Math.abs(hzToMidi(hz) - p)
    if (off > 6) octaves++
    cents.push(off * 100)
  })
  return { missed: missed / sung, octaves: octaves / sung, invented: invented / quiet, typical: quantile(cents, 0.5) }
}

describe('pitch tracking', () => {
  it.each([['a man', man], ['a woman', woman]])('follows %s through slurs, vibrato and consonants', (_who, s) => {
    const r = tracked(s)
    expect(r.octaves).toBeLessThan(0.001)
    expect(r.missed).toBeLessThan(0.02)
    expect(r.invented).toBeLessThan(0.05)
    // The voice itself jitters by about 7 cents from pulse to pulse.
    expect(r.typical).toBeLessThan(5)
  })

  it('stays in the right octave on every vowel, low to high, even breathy', () => {
    for (const [v, lo, hi] of [[MAN, 40, 64], [WOMAN, 54, 81]] as const) {
      const notes: TestNote[] = []
      for (let m = lo; m <= hi; m += 3) for (const vowel of ['a', 'e', 'i', 'o', 'u'] as const) notes.push({ midi: m, dur: 0.16, gap: 0.03, vowel, vibrato: [6, 40] })
      expect(tracked(sing(notes, { sampleRate: SR, ...v, breath: 0.1 })).octaves).toBeLessThan(0.01)
    }
  })

  it('measures a clean voice to within a cent', () => {
    expect(tracked(sing(PHRASE, { sampleRate: SR, ...WOMAN, jitter: 0, shimmer: 0, breath: 0 })).typical).toBeLessThan(1)
  })
})

describe('finding the notes', () => {
  it.each([['a man', man], ['a woman', woman]])('hears the seven notes %s sang, with their pitch and vibrato', (_who, s) => {
    const { notes } = findNotes(detectPitch(s.x, SR))
    expect(notes).toHaveLength(7)
    notes.forEach((n, i) => {
      const sung = s.notes[i]
      expect(Math.abs(n.pitch - sung.centre)).toBeLessThan(0.05)
      expect(Math.abs(n.to - sung.to)).toBeLessThan(0.05)
      const v = PHRASE[i].vibrato
      if (!v) return expect(n.vibrato?.depth ?? 0).toBeLessThan(15)
      expect(Math.abs(n.vibrato!.rate / v[0] - 1)).toBeLessThan(0.08)
      expect(Math.abs(n.vibrato!.depth / v[1] - 1)).toBeLessThan(0.12)
    })
    expect(notes[4].drift).toBeGreaterThan(12)
    expect(notes[0].drift).toBeLessThan(12)
  })

  it('splits a note sung twice, and keeps quick runs apart', () => {
    const s = sing([{ midi: 60, dur: 0.3, onset: 'm' }, { midi: 60, dur: 0.3, onset: 'm' }, { midi: 62, dur: 0.12 }, { midi: 64, dur: 0.12 }, { midi: 65, dur: 0.12 }, { midi: 67, dur: 0.4 }], { sampleRate: SR, ...MAN })
    expect(findNotes(detectPitch(s.x, SR)).notes.map((n) => Math.round(n.pitch))).toEqual([60, 60, 62, 64, 65, 67])
  })
})
