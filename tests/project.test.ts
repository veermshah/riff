import { describe, expect, it } from 'vitest'
import example from '../examples/late-night-tape.riff.json'
import {
  addSection, applyLoop, emptyProject, flatten, guideFor, hearTake, layout, loopOf, moveSlot, newLane, newSection, nextName,
  normalizeProject, removeSlot, repeatSlot, splitSlot, stepSeconds, totalSteps, updateSection, type Lane, type Project, type Take
} from '@shared/project'
import { DEFAULT_TUNE, normalizeSong, type Note } from '@shared/song'

const note = (pitch: string, start: number, length = 2): Note => ({ pitch, start, length, velocity: 0.8 })
const take = (id: string, start: number, duration: number): Take => ({ id, name: id, kind: 'recorded', start, duration, tune: DEFAULT_TUNE })

/** Verse (2 bars), Chorus (1 bar), Verse again; 120 bpm, so a step is 1/8 s. */
function song(lanes: Lane[] = []): Project {
  const verse = { ...newSection('Verse', 2, { keys: [note('C4', 0), note('E4', 30)] }), id: 'v' }
  const chorus = { ...newSection('Chorus', 1, { keys: [note('G4', 4)], bass: [note('C2', 0, 8)] }), id: 'c' }
  return normalizeProject({
    title: 'Test', bpm: 120, key: 'C major', sections: [verse, chorus],
    slots: [{ id: '1', section: 'v' }, { id: '2', section: 'c' }, { id: '3', section: 'v' }],
    parts: [{ id: 'keys', name: 'Keys', instrument: 'keys' }, { id: 'bass', name: 'Bass', instrument: 'bass' }],
    lanes
  })
}
const spans = (p: Project) => p.lanes[0].clips.map((c) => [c.take, c.start, +(c.start + c.length / stepSeconds(p.bpm)).toFixed(3), +c.offset.toFixed(3)])

describe('older files', () => {
  it('opens a saved loop as a one-section song with the same notes', () => {
    const loop = normalizeSong(example)
    const p = normalizeProject(example)
    expect(p.sections).toHaveLength(1)
    expect(p.slots).toHaveLength(1)
    const back = loopOf(p, p.sections[0].id)
    expect(back.tracks).toEqual(loop.tracks)
    expect([back.title, back.bpm, back.key, back.bars, back.swing]).toEqual([loop.title, loop.bpm, loop.key, loop.bars, loop.swing])
  })

  it('keeps recordings under the same ids, where they were', () => {
    const p = normalizeProject({
      bars: 2, bpm: 120, lyrics: 'la la',
      vocals: [{ id: 'v1', name: 'Take 1', kind: 'recorded', start: 8, duration: 9, volume: 0.7, muted: true, tune: { on: true, strength: 0.4, speed: 0.1, followMelody: false } }]
    })
    expect(p.lyrics).toBe('la la')
    expect(p.lanes[0]).toMatchObject({ volume: 0.7, muted: true, takes: [{ id: 'v1', start: 8, duration: 9, tune: { strength: 0.4, followMelody: false } }] })
    // It used to stop at the end of the loop: 32 steps, so 24 steps = 3 s.
    expect(p.lanes[0].clips).toMatchObject([{ take: 'v1', start: 8, offset: 0, length: 3 }])
  })
})

describe('normalizeProject', () => {
  it('survives a round trip and garbage', () => {
    const lane = hearTake({ ...newLane('Vocal', 'vocal'), takes: [take('a', 0, 8)] }, 'a', 0, 999, 0.125)
    const p = song([lane])
    expect(normalizeProject(JSON.parse(JSON.stringify(p)))).toEqual(p)
    for (const junk of [null, {}, { sections: 'x' }, { sections: [], slots: [{}] }, { sections: [{ notes: 5 }], lanes: [{ takes: [{ id: 1 }], clips: [{ take: 'x' }] }] }]) {
      const q = normalizeProject(junk)
      expect(q.slots.length).toBeGreaterThan(0)
      expect(totalSteps(q)).toBeGreaterThan(0)
    }
  })
  it('drops notes an instrument cannot play and sections nothing uses', () => {
    const p = normalizeProject({
      sections: [{ id: 'a', name: 'Verse', bars: 1, notes: { d: [note('kick', 0), note('C4', 0), note('snare', 99)] } }, { id: 'b', name: 'Unused', bars: 1 }],
      slots: [{ id: '1', section: 'a' }, { id: '1', section: 'nope' }],
      parts: [{ id: 'd', name: 'Drums', instrument: 'drums' }]
    })
    expect(p.sections.map((s) => s.id)).toEqual(['a'])
    expect(p.sections[0].notes.d).toEqual([note('kick', 0)])
  })
  it('stops at ten minutes', () => {
    const p = normalizeProject({ bpm: 60, sections: [{ id: 'a', name: 'V', bars: 16 }], slots: Array.from({ length: 60 }, (_, i) => ({ id: `${i}`, section: 'a' })) })
    expect(totalSteps(p) * stepSeconds(p.bpm)).toBeLessThanOrEqual(600)
    expect(p.slots.length).toBe(9)
  })
})

describe('arranging', () => {
  it('lays sections end to end and repeats their notes', () => {
    const p = song()
    expect(layout(p).map((l) => [l.section.name, l.from, l.to])).toEqual([['Verse', 0, 32], ['Chorus', 32, 48], ['Verse', 48, 80]])
    const flat = flatten(p)
    expect(flat.bars).toBe(5)
    expect(flat.tracks[0].notes.map((n) => n.start)).toEqual([0, 30, 36, 48, 78])
    expect(flat.tracks[1].notes.map((n) => n.start)).toEqual([32])
  })

  it('edits every repeat at once, until one is made its own', () => {
    let p = song()
    const loop = loopOf(p, 'v')
    p = applyLoop(p, 'v', { ...loop, tracks: loop.tracks.map((t) => (t.id === 'keys' ? { ...t, notes: [note('A4', 2)] } : t)) })
    expect(flatten(p).tracks[0].notes.map((n) => n.start)).toEqual([2, 36, 50])
    p = splitSlot(p, '3')
    expect(p.sections.map((s) => s.name)).toEqual(['Verse', 'Chorus', 'Verse 2'])
    const own = p.slots[2].section
    p = applyLoop(p, own, { ...loopOf(p, own), tracks: [] }, 'here')
    expect(flatten(p).tracks[0].notes.map((n) => n.start)).toEqual([2, 36])
    expect(p.parts).toHaveLength(2)
  })

  it('removes a deleted instrument from every section', () => {
    const p = song()
    const loop = loopOf(p, 'v')
    const q = applyLoop(p, 'v', { ...loop, tracks: loop.tracks.filter((t) => t.id !== 'bass') })
    expect(q.parts.map((x) => x.id)).toEqual(['keys'])
    expect(q.sections.every((s) => !s.notes.bass)).toBe(true)
  })

  it('numbers new sections', () => {
    expect(nextName('Verse', ['Verse', 'Verse 2'])).toBe('Verse 3')
    expect(nextName('Chorus 2', ['Chorus 2'])).toBe('Chorus 3')
  })
  it('never removes the last section', () => {
    const p = emptyProject()
    expect(removeSlot(p, p.slots[0].id)).toBe(p)
  })
})

describe('vocals follow their sections', () => {
  // One take sung over the whole song (80 steps = 10 s) and a second ringing past the end.
  const sung = () => song([hearTake({ ...newLane('Vocal', 'vocal'), takes: [take('a', 0, 11)] }, 'a', 0, 999, 0.125)])

  it('leaves audio alone when nothing moves', () => {
    const p = sung()
    expect(spans(p)).toEqual([['a', 0, 88, 0]])
    expect(updateSection(p, 'v', { name: 'First verse' }).lanes).toBe(p.lanes)
  })
  it('opens a gap for an inserted section', () => {
    const p = addSection(sung(), newSection('Bridge', 1), 1)
    expect(spans(p)).toEqual([['a', 0, 32, 0], ['a', 48, 104, 4]])
  })
  it('moves the singing with a section, and back again', () => {
    const p = moveSlot(sung(), '2', 0)
    expect(spans(p)).toEqual([['a', 0, 16, 4], ['a', 16, 48, 0], ['a', 48, 88, 6]])
    expect(spans(moveSlot(p, '2', 1))).toEqual([['a', 0, 88, 0]])
  })
  it('cuts what was sung over a removed section', () => {
    expect(spans(removeSlot(sung(), '2'))).toEqual([['a', 0, 32, 0], ['a', 32, 72, 6]])
  })
  it('trims singing when a section gets shorter', () => {
    expect(spans(updateSection(sung(), 'c', { bars: 1 }))).toEqual([['a', 0, 88, 0]])
    const p = updateSection(sung(), 'v', { bars: 1 })
    expect(spans(p)).toEqual([['a', 0, 16, 0], ['a', 16, 72, 4]])
  })
  it('leaves a repeat silent', () => {
    expect(spans(repeatSlot(sung(), '2'))).toEqual([['a', 0, 48, 0], ['a', 64, 104, 6]])
  })
})

describe('takes', () => {
  it('hears the best part of each take', () => {
    let lane: Lane = { ...newLane('Vocal', 'vocal'), takes: [take('a', 0, 10), take('b', 16, 4)] }
    lane = hearTake(lane, 'a', 0, 80, 0.125)
    lane = hearTake(lane, 'b', 0, 32, 0.125)
    expect(lane.clips.map((c) => [c.take, c.start, c.offset, c.length])).toEqual([['a', 0, 0, 2], ['b', 16, 0, 2], ['a', 32, 4, 6]])
    lane = hearTake(lane, 'a', 16, 32, 0.125)
    expect(lane.clips).toMatchObject([{ take: 'a', start: 0, offset: 0, length: 10 }])
  })

  it('lines the melody up with a take that has moved', () => {
    const melody = [note('C4', 0, 8), note('D4', 32, 8), note('E4', 48, 8)]
    const p = song()
    const t = take('a', 0, 10)
    expect(guideFor(p, t, melody, [])).toEqual([{ midi: 60, from: 0, to: 1 }, { midi: 62, from: 4, to: 5 }, { midi: 64, from: 6, to: 7 }])
    // Seconds 4 to 6 of the take now play at step 48.
    expect(guideFor(p, t, melody, [{ id: 'x', take: 'a', start: 48, offset: 4, length: 2 }])).toEqual([{ midi: 64, from: 4, to: 5 }])
  })
})
