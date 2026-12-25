import { describe, expect, it } from 'vitest'
import { played } from '../src/shared/feel'
import { cleanNotes, normalizeSong, spelled } from '../src/shared/song'
import { songToMidi } from '../src/shared/midi'
import { fromLoop, normalizeProject } from '../src/shared/project'
import { Sequencer } from '../src/renderer/src/lib/sequencer'

const n = (pitch: string, start: number, extra: object = {}) => ({ pitch, start, length: 2, velocity: 0.7, ...extra })

describe('how a part is played', () => {
  it('leaves notes alone until it is asked for', () => {
    expect(played(n('C4', 0), 'p', undefined, 0.1)).toEqual([{ note: n('C4', 0), shift: 0 }])
  })

  it('is loose by a few milliseconds, the same way every time, and keeps chords together', () => {
    const all = Array.from({ length: 64 }, (_, i) => played(n('C4', i), 'p', { loose: 1 }, 0.1)[0])
    expect(Math.max(...all.map((h) => Math.abs(h.shift)))).toBeLessThan(0.0145)
    expect(new Set(all.map((h) => h.shift)).size).toBeGreaterThan(60)
    expect(Math.abs(all.reduce((s, h) => s + h.shift, 0) / 64)).toBeLessThan(0.002)
    expect(played(n('C4', 5), 'p', { loose: 1 }, 0.1)).toEqual([all[5]])
    const spread = (at: number) => Math.abs(played(n('C4', at), 'p', { loose: 1 }, 0.1)[0].shift - played(n('E4', at), 'p', { loose: 1 }, 0.1)[0].shift)
    expect(Math.max(...Array.from({ length: 32 }, (_, i) => spread(i)))).toBeLessThan(0.0085)
  })

  it('lays back, and plays harder or softer without leaving the range', () => {
    expect(played(n('C4', 0), 'p', { late: 1 }, 0.1)[0].shift).toBeCloseTo(0.028)
    const at = (velocity: number, force: number) => played({ ...n('C4', 0), velocity }, 'p', { force }, 0.1)[0].note.velocity
    expect(at(0.4, 1)).toBeGreaterThan(0.5)
    expect(at(0.4, -1)).toBeLessThan(0.3)
    expect(at(1, 1)).toBe(1)
  })
})

describe('rolls', () => {
  it('come from an AI as part of the pitch, and go back the same way', () => {
    const notes = cleanNotes([n('hat x3', 0), n('hat', 4), n('hat ×99', 8), n('kick x1', 0)], 'drums', 16)
    expect(notes.map((x) => [x.pitch, x.roll])).toEqual([['hat', 3], ['kick', undefined], ['hat', undefined], ['hat', 8]])
    expect(spelled(notes).map((x) => x.pitch)).toEqual(['hat x3', 'kick', 'hat', 'hat x8'])
    expect(cleanNotes([n('C4 x2', 0)], 'piano', 16)[0]).toMatchObject({ pitch: 'C4', roll: 2 })
    expect(normalizeSong({ tracks: [{ instrument: 'drums', notes }] }).tracks[0].notes).toEqual(notes)
  })

  it('are struck evenly within the note and swell', () => {
    const hits = played(n('hat', 0, { length: 4, roll: 3 }), 'p', undefined, 0.12)
    expect(hits.map((h) => +h.shift.toFixed(3))).toEqual([0, 0.16, 0.32])
    expect(hits[0].note.velocity).toBeLessThan(hits[2].note.velocity)
    expect(hits[2].note.velocity).toBeCloseTo(0.7)
  })

  it('are written out in MIDI', () => {
    const ons = (roll?: number) => {
      const bytes = songToMidi({ ...normalizeSong({ bars: 1, tracks: [{ instrument: 'drums', notes: [n('hat', 0, roll ? { roll } : {})] }] }) })
      return bytes.filter((b, i) => b === 0x99 && bytes[i + 1] === 42).length
    }
    expect([ons(), ons(4)]).toEqual([1, 4])
  })
})

describe('the kick', () => {
  const song = normalizeProject(fromLoop({
    bpm: 120, bars: 1, tracks: [
      { id: 'd', name: 'Drums', instrument: 'drums', notes: [n('kick', 0), n('hat', 2), n('kick', 8)] },
      { id: 'p', name: 'Pad', instrument: 'pad', notes: [n('C4', 0, { length: 16 })] }
    ]
  }))
  const kicks = (p = song, whole = song) => {
    const at: number[] = []
    const seq = new Sequencer({ note: () => {}, clip: () => {}, kick: (t) => at.push(+t.toFixed(3)) })
    seq.load(p, whole)
    seq.start(0, 0)
    seq.advance(10)
    return at
  }
  it('makes room even when only another part is heard, so stems add up', () => {
    expect(kicks()).toEqual([0, 1])
    expect(kicks({ ...song, parts: song.parts.filter((x) => x.id === 'p') })).toEqual([0, 1])
  })
  it('does nothing while the drums are muted', () => {
    const quiet = { ...song, parts: song.parts.map((x) => (x.id === 'd' ? { ...x, muted: true } : x)) }
    expect(kicks(quiet, quiet)).toEqual([])
  })
})
