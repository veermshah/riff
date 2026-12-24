import { describe, expect, it } from 'vitest'
import { addMelody, heardNotes, humToMelody, melodyOf, tuningOf, type HeardNote } from '@shared/hum'
import { emptyProject, layout, normalizeProject } from '@shared/project'
import { pitchToMidi } from '@shared/song'
import { MAN, WOMAN, sing, type TestNote } from './helpers/voice'

const SR = 44100
/** Seconds of one 16th at 90 bpm. */
const S = 60 / 90 / 4

/** A hummed tune in A minor with everything a hummer does: slides, scoops, vibrato, slurs and a note hummed twice. */
const TUNE: [midi: number, start: number, length: number, extra?: Partial<TestNote>][] = [
  [57, 0, 4, { scoop: 200 }], [60, 4, 2], [62, 6, 2, { scoop: 100 }], [64, 8, 8, { vibrato: [5.5, 60], drift: 25 }],
  [64, 18, 2, { onset: 'm' }], [62, 20, 2], [60, 22, 2, { scoop: 150 }], [57, 24, 6, { vibrato: [5, 45] }]
]
const hum = (by = 0, cents = 0) => {
  let at = 0
  return TUNE.map(([midi, start, length, extra]): TestNote => {
    const gap = (start - at) * S
    at = start + length
    return { midi: midi + by, dur: length * S, vowel: 'u', cents, ...(gap > 0 ? { gap } : {}), ...extra }
  })
}
const want = (by = 0) => TUNE.map(([m, start]) => [m + by, start])
const got = (r: { notes: { pitch: string; start: number }[] }) => r.notes.map((n) => [pitchToMidi(n.pitch), n.start])
const opts = { bpm: 90, key: 'A minor', steps: 64, onBeat: false }

describe('hum to melody', () => {
  it('hears the notes through slides and vibrato', () => {
    const notes = heardNotes(sing(hum(), { sampleRate: SR, ...MAN }).x, SR)
    expect(notes).toHaveLength(TUNE.length)
    notes.forEach((n, i) => {
      expect(Math.abs(n.midi - TUNE[i][0])).toBeLessThan(0.15)
      expect(Math.abs(n.from - (0.15 + TUNE[i][1] * S))).toBeLessThan(0.09)
    })
  })
  it('puts them on the grid, with their lengths', () => {
    const r = humToMelody(sing(hum(), { sampleRate: SR, ...MAN }).x, SR, opts)
    expect(got(r)).toEqual(want())
    expect(r.notes.map((n) => n.length)).toEqual(TUNE.map(([, , l]) => l))
    expect(r).toMatchObject({ moved: 0, cut: false, bars: 2 })
  })
  it('follows someone humming flat, or in another key', () => {
    const flat = humToMelody(sing(hum(12, -38), { sampleRate: SR, ...WOMAN }).x, SR, opts)
    expect(got(flat)).toEqual(want(12))
    expect(Math.abs(flat.cents + 38)).toBeLessThan(8)
    const high = humToMelody(sing(hum(1), { sampleRate: SR, ...MAN }).x, SR, opts)
    expect(high.moved).toBe(-1)
    expect(got(high)).toEqual(want())
  })
  it('keeps every note in the key', () => {
    const r = humToMelody(sing([57, 59, 61, 64].map((midi) => ({ midi, dur: 0.6 })), { sampleRate: SR, ...MAN }).x, SR, opts)
    expect(r.notes).toHaveLength(4)
    for (const n of r.notes) expect([0, 2, 4, 5, 7, 9, 11]).toContain(pitchToMidi(n.pitch)! % 12)
  })
  it('says nothing when nobody hummed', () => {
    expect(humToMelody(new Float32Array(SR), SR, opts).notes).toEqual([])
    expect(humToMelody(new Float32Array(0), SR, opts).notes).toEqual([])
  })

  const heard = (list: [from: number, to: number][]): HeardNote[] => list.map(([a, b]) => ({ from: a * S, to: b * S, midi: 57, level: 0.2 }))
  it('keeps the wait before the first note only when hummed to a click', () => {
    const notes = heard([[4.2, 6], [8.1, 10]])
    expect(melodyOf(notes, { ...opts, onBeat: true }).notes.map((n) => n.start)).toEqual([4, 8])
    expect(melodyOf(notes, opts).notes.map((n) => n.start)).toEqual([0, 4])
  })
  it('never puts two notes in one place and stops at the end of the section', () => {
    const r = melodyOf(heard([[0, 0.7], [0.75, 1.3], [1.35, 1.7], [30, 40], [41, 44]]), { ...opts, steps: 32, onBeat: true })
    expect(new Set(r.notes.map((n) => n.start)).size).toBe(r.notes.length)
    expect(r.cut).toBe(true)
    expect(Math.max(...r.notes.map((n) => n.start + n.length))).toBeLessThanOrEqual(32)
    expect(r.bars).toBe(3)
  })
  it('measures tuning around the circle', () => {
    expect(tuningOf([60.45, 62.55, 64.5])).toBeCloseTo(0.5, 1)
    expect(tuningOf([59.7, 61.7])).toBeCloseTo(-0.3, 5)
  })

  it('becomes a part of the section, which grows only while it is empty', () => {
    const p = emptyProject()
    const melody = melodyOf(heard([[0, 4], [90, 100]]), { ...opts, steps: 256, onBeat: true })
    const one = addMelody(p, p.sections[0].id, melody, 'part')!
    expect(one.project.sections[0].bars).toBe(7)
    expect(one.project.parts[0]).toMatchObject({ name: 'My melody', locked: true })
    expect(normalizeProject(one.project)).toEqual(one.project)
    // Now it has notes, so the next one has to fit, and a guide melody is replaced, not doubled.
    const long = melodyOf(heard([[0, 4], [120, 130]]), { ...opts, steps: 256, onBeat: true })
    const two = addMelody(addMelody(one.project, p.sections[0].id, long, 'vocal')!.project, p.sections[0].id, melody, 'vocal')!
    expect(layout(two.project)[0].section.bars).toBe(7)
    expect(two.project.parts.map((x) => x.name)).toEqual(['My melody', 'Vocal'])
    expect(two.project.sections[0].notes[two.part]).toHaveLength(2)
  })
})
