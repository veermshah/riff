import { describe, expect, it } from 'vitest'
import type { AiSource, AiTask } from '../src/shared/backing'
import { addVersion, bandLane, endRange, hearBefore, hearVersion, laneFor, MARGIN, missingEnd, pieceWindow, settle, versionsOf } from '../src/shared/backingLanes'
import { fitToSong } from '../src/shared/dsp/fit'
import { addSection, layout, moveSlot, newSection, newSlot, normalizeProject, placesOf, stepSeconds, type Project, type Take } from '../src/shared/project'
import { DEFAULT_TUNE } from '../src/shared/song'

// 120 bpm: a step is 0.125 s and a bar 2 s. Verse, Chorus, Verse 2, 8 bars (16 s) each.
const STEP = 0.125
const song = (): Project => {
  const sections = ['Verse', 'Chorus', 'Outro'].map((n) => newSection(n, 8))
  return { ...normalizeProject({ sections: [] , slots: [] }), bpm: 120, sections, slots: sections.map((s) => newSlot(s.id)), lanes: [] }
}
const source = (task: AiTask): AiSource => ({ engine: 'ACE-Step 1.5', prompt: 'soul', task, bpm: 120 })
const take = (id: string, start: number, seconds: number, task: AiTask = 'follow'): Take =>
  ({ id, name: id, kind: 'imported', start, duration: seconds, tune: DEFAULT_TUNE, source: source(task) })
const withBand = (p = song(), seconds = 50) => {
  const lane = laneFor()
  return addVersion(addVersion(p, take('v1', 0, seconds), { lane, hear: true }), take('v2', 0, seconds), { lane, hear: false })
}
const heard = (p: Project) => bandLane(p)!.clips.map((c) => [c.take, c.start, +(c.offset / STEP).toFixed(3), +(c.length / STEP).toFixed(3)])

describe('versions of the backing music', () => {
  it('puts a new band in place of the built-in one, and stacks versions on one track', () => {
    const p = withBand()
    expect(p.bandMuted).toBe(true)
    expect(p.lanes).toHaveLength(1)
    expect(p.lanes[0].kind).toBe('music')
    expect(heard(p)).toEqual([['v1', 0, 0, 400]])
    const q = hearVersion(p, p.lanes[0].id, 'v2')
    expect(heard(q)).toEqual([['v2', 0, 0, 400]])
    expect(versionsOf(q, q.lanes[0])).toMatchObject([{ label: 'Whole song', whole: true, versions: [{ name: '1', heard: false }, { name: '2', heard: true }] }])
  })

  it('leaves the built-in band alone for one instrument, on a track of its own', () => {
    const drums = { ...take('d', 0, 50, 'vocal'), source: { ...source('vocal'), part: 'drums' } }
    const p = addVersion(song(), drums, { lane: laneFor('AI drums'), hear: true })
    expect(p.bandMuted).toBe(false)
    expect(bandLane(p)).toBeUndefined()
  })

  it('makes one section again and can go back', () => {
    const p = withBand()
    const { send, make, range } = pieceWindow(p, p.lanes[0], [128, 256])
    expect(send).toEqual([0, 400])
    expect(make).toEqual([128, 256])
    expect(range[0]).toBeCloseTo(16 - MARGIN)
    expect(range[1]).toBeCloseTo(32 + MARGIN)
    const piece = take('c1', send[0] + range[0] / STEP, range[1] - range[0], 'redo')
    const q = addVersion(p, piece, { lane: p.lanes[0], hear: true })
    expect(heard(q)).toEqual([['v1', 0, 0, 128], ['c1', 128, 0.32, 128], ['v1', 256, 256, 144]])
    const [, chorus] = versionsOf(q, q.lanes[0])
    expect(chorus).toMatchObject({ label: 'Chorus', range: [128, 256], versions: [{ heard: true }] })
    expect(versionsOf(q, q.lanes[0])[0].versions.map((v) => v.heard)).toEqual([true, false])
    const back = hearBefore(q, q.lanes[0].id, chorus)
    expect(heard(back)).toEqual([['v1', 0, 0, 400]])
    expect(heard(hearVersion(back, back.lanes[0].id, 'c1'))).toEqual(heard(q))
  })

  it('works on music whose sections have been moved', () => {
    let p = withBand(song(), 48)
    // Outro, Verse, Chorus: the track is now in two pieces.
    p = moveSlot(p, p.slots[2].id, 0)
    expect(heard(p)).toEqual([['v1', 0, 256, 128], ['v1', 128, 0, 256]])
    const chorus = layout(p)[2]
    const { send, range } = pieceWindow(p, bandLane(p)!, [chorus.from, chorus.to])
    // What is sent is the song in its new order, with 20 seconds before the chorus.
    expect(send).toEqual([96, 384])
    p = addVersion(p, take('c1', send[0] + range[0] / STEP, range[1] - range[0], 'redo'), { lane: p.lanes[0], hear: true })
    expect(heard(p)).toEqual([['v1', 0, 256, 128], ['v1', 128, 0, 128], ['c1', 256, 0.32, 128]])
    // Moving on, the new chorus and its version list go along.
    p = moveSlot(p, p.slots[2].id, 0)
    expect(heard(p)[0]).toEqual(['c1', 0, 0.32, 128])
    expect(versionsOf(p, p.lanes[0])[1]).toMatchObject({ label: 'Chorus', range: [0, 128] })
    p = hearVersion(p, p.lanes[0].id, 'v2')
    // Chorus and Outro follow each other in the recording too, so they play as one.
    expect(heard(p)).toEqual([['v2', 0, 128, 256], ['v2', 256, 0, 128]])
  })

  it('puts a version in the right place when the song was rearranged while it was made', () => {
    const then = song()
    const now = moveSlot(then, then.slots[2].id, 0)
    const t = settle(take('v1', 0, 48), then, now)
    expect(placesOf(t).map((x) => [x.start, x.offset])).toEqual([[0, 32], [128, 0]])
    expect(settle(take('v1', 0, 48), then, then)).toEqual(take('v1', 0, 48))
  })

  it('fills the end after the song grew', () => {
    const short = withBand(song(), 48)
    // Straight from the model the track may simply be too short.
    const p = { ...short, lanes: short.lanes.map((l) => ({ ...l, clips: l.clips.map((c) => ({ ...c, length: 40 })) })) }
    expect(missingEnd(p, p.lanes[0])).toBeCloseTo(8)
    const range = endRange(p, p.lanes[0])
    expect(range).toEqual([304, 384])
    const w = pieceWindow(p, p.lanes[0], range)
    expect(w.send).toEqual([144, 320])
    expect(w.range[1]).toBeCloseTo((384 - 144) * STEP + MARGIN)
    expect(missingEnd(addSection(short, newSection('Chorus', 16)), addSection(short, newSection('Chorus', 16)).lanes[0])).toBeCloseTo(32)
    // Never more at once than the model can make.
    const long = pieceWindow(p, p.lanes[0], [0, 3000])
    expect(long.range[1] - long.range[0]).toBeLessThanOrEqual(90)
  })
})

describe('fitting music to the song', () => {
  const rate = 24000
  const clicks = (seconds: number, late: number, bpm = 120) => {
    const x = new Float32Array(seconds * rate)
    for (let i = 0; i * (60 / bpm) < seconds; i++) {
      const at = Math.round((i * (60 / bpm) + late) * rate)
      for (let j = 0; j < 900 && at + j < x.length; j++) if (at + j >= 0) x[at + j] += (i % 4 ? 0.4 : 0.9) * Math.sin(j / (i % 2 ? 1.2 : 12)) * Math.exp(-j / 200)
    }
    return x
  }
  const first = (x: Float32Array) => x.findIndex((v) => Math.abs(v) > 0.05) / rate

  it('starts on the first beat and ends with the song', () => {
    const fit = fitToSong({ audio: [clicks(30, 0.25)], sampleRate: rate, guide: [clicks(24, 0)], guideRate: rate, along: true, bpm: 120, seconds: 20 })
    expect(fit.verdict).toBe('on')
    expect(first(fit.channels[0])).toBeLessThan(0.006)
    expect(fit.channels[0].length / rate).toBeCloseTo(24)
    expect(Math.abs(fit.channels[0].at(-1)!)).toBeLessThan(0.01)
  })

  it('adds silence when the music came in early', () => {
    const fit = fitToSong({ audio: [clicks(30, 0.8)], sampleRate: rate, guide: null, guideRate: 0, along: false, bpm: 120, seconds: 20 })
    expect(fit.verdict).toBe('on')
    // 0.8 s late and 1.2 s early are the same thing in bars of two seconds; the nearest bar line wins.
    expect(first(fit.channels[0])).toBeLessThan(0.02)
    expect(stepSeconds(120)).toBe(STEP)
  })
})
