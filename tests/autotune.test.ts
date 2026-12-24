import { describe, expect, it } from 'vitest'
import { detectPitch, hzToMidi } from '@shared/vocals/pitch'
import { DEFAULT_TUNE, normalizeTune, type TuneSettings } from '@shared/song'
import { editNote, editedNotes, joinNotes, normalizeEdits, splitNote } from '@shared/vocals/edits'
import { findNotes, measureNote } from '@shared/vocals/notes'
import { takeClock } from '@shared/vocals/takeClock'
import { TUNE_PRESETS, analyse, autotune, presetOf, tuneNotes, type TuneContext, type TunePreset } from '@shared/vocals/tune'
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

const C_MAJOR: TuneContext = { sampleRate: SR, key: 'C major', guide: [], early: 0.12 }
const preset = (name: TunePreset, more: Partial<TuneSettings> = {}): TuneSettings => ({ on: true, followMelody: false, ...TUNE_PRESETS[name], ...more })
const inC = (by: number) => ({ ...C_MAJOR, key: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][((by % 12) + 12) % 12] + ' major' })

/** Every note of the original, measured again in the result. */
function heard(s: Sung, out: Float32Array) {
  const before = findNotes(detectPitch(s.x, SR))
  const after = findNotes(detectPitch(out, SR))
  return before.notes.map((n, i) => ({ sung: n, now: measureNote(after, n.from, n.to), want: s.notes[i].midi }))
}

/** The sharpest burst in each millisecond next to the sharpest the original has nearby. */
function worstClick(x: Float32Array, y: Float32Array): number {
  const B = SR / 1000
  const bursts = (z: Float32Array) => {
    const e = new Float64Array(Math.floor(z.length / B))
    for (let i = 3; i < e.length * B; i++) e[Math.floor(i / B)] = Math.max(e[Math.floor(i / B)], Math.abs(z[i] - 3 * z[i - 1] + 3 * z[i - 2] - z[i - 3]))
    return e
  }
  const a = bursts(x), b = bursts(y)
  return b.reduce((worst, v, i) => Math.max(worst, v / Math.max(0.004, ...a.slice(Math.max(0, i - 20), i + 21))), 0)
}

describe.each([['a man', man, -7], ['a woman', woman, 8]])('tuning %s', (_who, s, by) => {
  const known = analyse(s.x, SR)
  const run = (tune: TuneSettings, edits?: Parameters<typeof autotune>[3]) => autotune(s.x, inC(by), tune, edits, known)

  it('Natural puts every note within 5 cents and keeps the vibrato', () => {
    const out = run(preset('natural'))
    expect(out.length).toBe(s.x.length)
    for (const { sung, now, want } of heard(s, out)) {
      expect(Math.abs(now.pitch - want)).toBeLessThan(0.05)
      if (sung.vibrato) expect(Math.abs(now.vibrato!.depth / sung.vibrato.depth - 1)).toBeLessThan(0.1)
    }
    expect(worstClick(s.x, out)).toBeLessThan(1.6)
  })

  it('Hard tune stands still on the note and steps to the next', () => {
    const out = run(preset('hard'))
    const t = findNotes(detectPitch(out, SR))
    for (const { now, want } of heard(s, out)) {
      expect(Math.abs(now.pitch - want)).toBeLessThan(0.05)
      expect(now.drift).toBeLessThan(6)
      expect(now.vibrato?.depth ?? 0).toBeLessThan(8)
    }
    // Between two slurred notes the pitch is hardly ever anywhere in between.
    const at = s.notes[1].to
    const between = Array.from(t.track.f0).filter((hz, i) => {
      const time = t.track.offset + i * t.track.hop
      const m = hz && hzToMidi(hz)
      return Math.abs(time - at) < 0.06 && m > s.notes[1].midi + 0.15 && m < s.notes[2].midi - 0.15
    })
    expect(between.length).toBeLessThan(5)
    expect(worstClick(s.x, out)).toBeLessThan(1.6)
  })

  it('leaves silence, breaths and hard consonants alone', () => {
    const out = run(preset('tight'))
    // Around the s and the k nothing is voiced.
    for (const at of [s.notes[3].from - 0.06, s.notes[5].from - 0.05]) {
      const i = Math.round(at * SR)
      expect(Array.from(out.slice(i, i + 800))).toEqual(Array.from(s.x.slice(i, i + 800)))
    }
  })

  it('obeys changes to single notes', () => {
    const notes = editedNotes(known.singing, undefined)
    let edits = editNote(undefined, notes[2], { pitch: s.notes[2].midi + 2 })
    edits = editNote(edits, notes[0], { asSung: true })
    edits = editNote(edits, notes[6], { vibrato: 0 })
    const now = heard(s, run(preset('natural'), edits))
    expect(Math.abs(now[2].now.pitch - s.notes[2].midi - 2)).toBeLessThan(0.05)
    expect(Math.abs(now[0].now.pitch - now[0].sung.pitch)).toBeLessThan(0.03)
    expect(now[6].now.vibrato?.depth ?? 0).toBeLessThan(10)
    // Moved by hand counts even with autotune off, and nothing else moves then.
    const off = heard(s, run({ ...preset('natural'), on: false }, editNote(undefined, notes[2], { pitch: s.notes[2].midi - 1 })))
    expect(Math.abs(off[2].now.pitch - s.notes[2].midi + 1)).toBeLessThan(0.05)
    expect(Math.abs(off[4].now.pitch - off[4].sung.pitch)).toBeLessThan(0.02)
  })
})

describe('tuning', () => {
  it('does not touch singing that is in tune', () => {
    const s = sing([{ midi: 57, dur: 0.7 }, { midi: 60, dur: 1.1, vowel: 'o', vibrato: [5.5, 45], gap: 0.1 }, { midi: 64, dur: 0.7, vowel: 'e', gap: 0.1 }], { sampleRate: SR, ...MAN })
    const out = autotune(s.x, C_MAJOR, preset('natural'))
    const before = detectPitch(s.x, SR), after = detectPitch(out, SR)
    const moved = Array.from(before.f0).flatMap((hz, i) => (hz && after.f0[i] ? [100 * Math.abs(hzToMidi(hz) - hzToMidi(after.f0[i]))] : []))
    expect(quantile(moved, 0.5)).toBeLessThan(0.1)
    expect(quantile(moved, 0.95)).toBeLessThan(1.5)
    let diff = 0, all = 0
    out.forEach((v, i) => { diff += (v - s.x[i]) ** 2; all += s.x[i] ** 2 })
    expect(10 * Math.log10(diff / all)).toBeLessThan(-20)
  })

  it('follows the melody where it was meant, and the key where the singer did something else', () => {
    const known = analyse(man.x, SR)
    const guide = man.notes.map((n, i) => ({ midi: i === 1 ? n.midi + 13 : i === 4 ? n.midi + 6 : n.midi, from: n.from, to: n.to }))
    const got = tuneNotes(known.singing, { ...inC(-7), guide }, { ...preset('natural'), followMelody: true })
    expect(got[1]).toMatchObject({ target: man.notes[1].midi + 1, by: 'melody' })
    expect(got[4]).toMatchObject({ target: man.notes[4].midi, by: 'scale' })
    // Notes the singer picked win over the key.
    const picked = tuneNotes(known.singing, inC(-7), { ...preset('natural'), notes: [0, 6] })
    for (const n of picked) expect([0, 6]).toContain(((n.target % 12) + 12) % 12)
  })

  it('keeps old settings meaning what they meant', () => {
    expect(normalizeTune({ on: true, strength: 0.4, speed: 0, followMelody: false })).toEqual({ on: true, strength: 0.4, speed: 0, followMelody: false })
    expect(normalizeTune(undefined)).toEqual(DEFAULT_TUNE)
    expect(normalizeTune({ ...DEFAULT_TUNE, vibrato: 9, notes: [3, 3, 40, 'x'] })).toMatchObject({ vibrato: 2, notes: [3] })
    expect(presetOf(DEFAULT_TUNE)).toBe('natural')
    // The old robotic end of the slider still flattens everything.
    const out = autotune(man.x, inC(-7), normalizeTune({ on: true, strength: 1, speed: 0, followMelody: false }))
    expect(heard(man, out)[2].now.vibrato?.depth ?? 0).toBeLessThan(8)
  })

  it('copes with nothing, noise and scraps', () => {
    for (const n of [0, 10, 3000, 30000]) {
      const x = Float32Array.from({ length: n }, (_, i) => Math.sin(i * i) * 0.1)
      const out = autotune(x, C_MAJOR, preset('hard'))
      expect(out.length).toBe(n)
      expect(out.every(Number.isFinite)).toBe(true)
    }
  })
})

describe('changes to single notes', () => {
  const s = analyse(man.x, SR).singing
  it('splits and joins, and undoes itself', () => {
    const notes = editedNotes(s, undefined)
    const at = notes[2].from + 0.4
    const cut = splitNote(editNote(undefined, notes[2], { amount: 0.5 }), { ...notes[2], edit: { at: 0, amount: 0.5 } }, at)
    const split = editedNotes(s, cut)
    expect(split).toHaveLength(8)
    expect(split[2].to).toBe(at)
    expect(split.slice(2, 4).map((n) => n.edit?.amount)).toEqual([0.5, 0.5])
    const whole = joinNotes(cut, split[2], split[3])
    expect(whole?.cuts).toBeUndefined()
    expect(editedNotes(s, whole)).toHaveLength(7)
    const joined = joinNotes(undefined, notes[0], notes[1])
    expect(editedNotes(s, joined)).toHaveLength(6)
    expect(editNote(cut, split[2], null)?.notes).toHaveLength(1)
  })
  it('reads saved changes and drops junk', () => {
    expect(normalizeEdits({ cuts: [2, 1, 'x', -4], joins: [], notes: [{ at: 1 }, { at: 1, pitch: 900 }, null] })).toEqual({ cuts: [1, 2], notes: [{ at: 1, pitch: 120 }] })
    expect(normalizeEdits({})).toBeUndefined()
    expect(normalizeEdits('no')).toBeUndefined()
  })
})

describe('where a take sits in the song', () => {
  const take = { id: 'a', name: 'a', kind: 'recorded' as const, start: 16, duration: 8, tune: DEFAULT_TUNE }
  it('reads times off the bars, also when its pieces were moved apart', () => {
    const whole = takeClock(take, 0.125)
    expect(whole.stepAt(1)).toBe(24)
    expect(whole.marks(16).map((m) => m.time)).toEqual([0, 2, 4, 6, 8])
    const apart = takeClock({ ...take, places: [{ start: 0, offset: 4, length: 4 }, { start: 64, offset: 0, length: 3 }] }, 0.125)
    expect(apart.stepAt(5)).toBe(8)
    expect(apart.stepAt(1)).toBe(72)
    expect(apart.placed(3.5)).toBe(false)
    expect(apart.stepAt(3.2)).toBeCloseTo(89.6)
  })
})
