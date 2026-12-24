import { beforeEach, describe, expect, it } from 'vitest'
import { newLane, newSection, normalizeProject, type Project } from '@shared/project'
import { Sequencer } from '../src/renderer/src/lib/sequencer'

/** Three sections of four bars at 120 bpm (8 s each) with one 24 s vocal across all of them. */
const song: Project = normalizeProject({
  bpm: 120,
  sections: ['a', 'b', 'c'].map((id) => ({ ...newSection(id, 4), id })),
  slots: ['a', 'b', 'c'].map((id) => ({ id, section: id })),
  lanes: [{ ...newLane('Vocal', 'vocal'), id: 'v', takes: [{ id: 't', name: 't', kind: 'recorded', start: 0, duration: 24 }], clips: [{ id: 'c', take: 't', start: 0, offset: 0, length: 24 }] }]
})

describe('switching the loop while audio plays', () => {
  let sounding: { at: number; offset: number; until: number }[]
  let seq: Sequencer
  const run = (from: number, to: number) => { for (let t = from; t < to; t += 0.05) seq.advance(t + 0.15) }
  /** What the engine does: stop what the lane plays, then ask for it again. */
  const setLoop = (loop: [number, number] | null, now: number) => {
    seq.loop = loop
    const at = now + 0.04
    sounding = sounding.filter((s) => s.at < at).map((s) => ({ ...s, until: Math.min(s.until, at) }))
    seq.refresh('v', at)
  }
  /** Seconds into the take heard at a moment, for every copy sounding. */
  const heard = (t: number) => sounding.filter((s) => t >= s.at && t < s.until).map((s) => +(s.offset + t - s.at).toFixed(3))

  beforeEach(() => {
    sounding = []
    seq = new Sequencer({ note() {}, clip: (_lane, _clip, at, offset, length) => sounding.push({ at, offset, until: at + length }) })
    seq.load(song)
  })

  it('plays one copy when a loop is switched on', () => {
    seq.start(0, 0, null)
    run(0, 4)
    setLoop([0, 64], 4)
    run(4, 20)
    expect([3, 5, 7.9, 9, 15, 17].map(heard)).toEqual([[3], [5], [7.9], [1], [7], [1]])
  })
  it('plays on when the loop is switched off', () => {
    seq.start(0, 0, [0, 64])
    run(0, 12)
    setLoop(null, 12)
    run(12, 30)
    expect([5, 9, 13, 17, 25].map(heard)).toEqual([[5], [1], [5], [9], [17]])
  })
  it('copes with a switch just before the loop comes round', () => {
    seq.start(0, 0, [0, 64])
    run(0, 7.9)
    setLoop(null, 7.9)
    run(7.9, 20)
    expect([7.8, 7.96, 9, 17].map(heard)).toEqual([[7.8], [7.96], [1], [9]])
  })
  it('keeps the audio when something changes during the count-in', () => {
    seq.start(32, 2, null)
    setLoop([0, 64], 0.5)
    run(0.5, 10)
    expect([1, 3, 7].map(heard)).toEqual([[], [5], [1]])
  })
})
