import { describe, expect, it } from 'vitest'
import { monoLoss, toneBalance, typicalAt } from '@shared/dsp/tone'
import { laneSound, paperFacts, pitchOff, sectionFacts, shapeFacts, singingFacts, singingIn, sungLanes, wordFacts, type Sound } from '@shared/feedback'
import { measureLoudness } from '@shared/loudness'
import { normalizeProject, stepSeconds, type Project } from '@shared/project'
import { midiToPitch } from '@shared/song'
import { MAN, WOMAN, random, sing, type TestNote } from './helpers/voice'

const SR = 44100
const BPM = 96
const STEP = stepSeconds(BPM)
/** Two bars of tune, sung four times: [semitones above A3, start, length]. */
const TUNE = [[0, 0, 4], [3, 4, 3], [5, 8, 3], [7, 12, 6], [5, 20, 3], [3, 24, 3], [0, 28, 3]]
const melody = Array.from({ length: 4 }, (_, r) => TUNE.map(([m, at, len]) => ({ midi: 57 + m, start: r * 32 + at, length: len }))).flat()

const song = (withTune: boolean, extra: object = {}): Project => normalizeProject({
  title: 'Kitchen Radio', bpm: BPM, key: 'A minor', lyrics: '',
  parts: withTune ? [{ id: 'v', name: 'Vocal', instrument: 'lead', muted: true }] : [],
  sections: [{ id: 'a', name: 'Verse 1', bars: 4 }, { id: 'b', name: 'Chorus', bars: 4 }].map((s, i) => ({
    ...s, notes: withTune ? { v: melody.filter((n) => Math.floor(n.start / 64) === i).map((n) => ({ pitch: midiToPitch(n.midi), start: n.start % 64, length: n.length, velocity: 0.8 })) } : {}
  })),
  slots: [{ id: 'x', section: 'a' }, { id: 'y', section: 'b' }], lanes: [], ...extra
})

/** Someone singing the tune, wrong in ways we choose. */
function performance(how: (n: { start: number; midi: number }) => { cents?: number; ms?: number }, voice = MAN, level = 0.5): Float32Array {
  const rnd = random(3)
  // The test singer needs a moment before the first note.
  let at = 0.15
  const notes = melody.map((n, i): TestNote => {
    const { cents = 0, ms = 0 } = how(n)
    const start = 0.5 + n.start * STEP + ms / 1000
    const dur = Math.max(0.2, n.length * STEP - 0.06)
    const gap = start - at
    at = start + dur
    return { midi: n.midi, dur, gap, cents: cents + (rnd() - 0.5) * 10, vowel: 'aeiou'[i % 5] as 'a', ...(n.length > 4 ? { vibrato: [5.5, 45] as [number, number] } : {}) }
  })
  return sing(notes, { sampleRate: SR, ...voice, level }).x.slice(Math.round(0.5 * SR))
}
const factsOf = (p: Project, x: Float32Array) => singingFacts(p, { id: 'l', name: 'Lead' }, singingIn({ sampleRate: SR, channels: [x] }))!

/** In tune and in time, but for one bar 40 cents flat and one phrase 90 ms late. */
const take = performance((n) => ({ cents: n.start >= 32 && n.start < 48 ? -40 : 0, ms: n.start >= 64 && n.start < 96 ? 90 : 0 }))

describe('singing', () => {
  it('finds a bar sung 40 cents flat, and nothing else', () => {
    for (const p of [song(true), song(false)]) {
      const f = factsOf(p, take)
      expect(f.pitch.spots).toHaveLength(1)
      const [s] = f.pitch.spots
      expect(Math.abs(s.cents + 40)).toBeLessThan(6)
      expect(Math.abs(s.from - 32)).toBeLessThan(0.7)
      expect(Math.abs(s.to - 50)).toBeLessThan(2)
      expect(Math.abs(f.pitch.lean)).toBeLessThan(6)
      expect(f.pitch.inTune).toBeGreaterThan(0.7)
      expect(f.pitch.off).toBeLessThan(10)
    }
  })
  it('points at the one phrase that drags', () => {
    const t = factsOf(song(true), take).timing!
    expect(Math.abs(t.lean)).toBeLessThan(12)
    expect(t.spots).toHaveLength(1)
    const [s] = t.spots
    expect(Math.abs(s.from - 64)).toBeLessThan(1.5)
    expect(Math.abs(s.to - 96)).toBeLessThan(2)
    expect(Math.abs(s.ms - 90)).toBeLessThan(12)
  })
  it('measures a singer who is late throughout, with and without a written tune', () => {
    const x = performance(() => ({ ms: 60 }), WOMAN)
    for (const [p, against] of [[song(true), 'melody'], [song(false), 'grid']] as const) {
      const t = factsOf(p, x).timing!
      expect(t.against).toBe(against)
      expect(Math.abs(t.lean - 60)).toBeLessThan(12)
      expect(t.spread).toBeLessThan(12)
      expect(t.spots).toEqual([])
    }
  })
  it('does not invent a beat for free singing', () => {
    const rnd = random(11)
    const wander = melody.map(() => (rnd() - 0.5) * 420)
    let i = 0
    expect(factsOf(song(false), performance(() => ({ ms: wander[i++] * 0.5 }))).timing).toBeUndefined()
  })
  it('allows an octave and a note outside the key', () => {
    const p = song(true)
    expect(pitchOff(p, [{ from: 0, to: 1, pitch: 69.1, drift: 0 }])).toBeCloseTo(10, 0)
    expect(pitchOff(song(false), [{ from: 0, to: 1, pitch: 61, drift: 0 }])).toBeCloseTo(0, 5)
  })

  it('lays a lane out along the song and leaves computer voices and doubles alone', () => {
    const take = (id: string, kind: string) => ({ id, name: id, kind, start: 0, duration: 1 })
    const p = song(false, {
      lanes: [
        { id: 'l', name: 'Lead', kind: 'vocal', takes: [take('one', 'recorded'), take('robot', 'generated')], clips: [{ id: 'c', take: 'one', start: 16, offset: 0.5, length: 0.25 }, { id: 'd', take: 'robot', start: 0, offset: 0, length: 1 }] },
        { id: 'm', name: 'Double', kind: 'vocal', follows: { lane: 'l', part: 'double' }, takes: [], clips: [] },
        { id: 'n', name: 'Quiet', kind: 'vocal', muted: true, takes: [take('two', 'recorded')], clips: [{ id: 'e', take: 'two', start: 0, offset: 0, length: 1 }] }
      ]
    })
    expect(sungLanes(p).map((l) => l.id)).toEqual(['l'])
    const ramp = Float32Array.from({ length: 8000 }, (_, i) => i / 8000)
    const s = laneSound(p, p.lanes[0], new Map<string, Sound>([['one', { sampleRate: 8000, channels: [ramp] }], ['robot', { sampleRate: 8000, channels: [ramp] }]]))!
    const at = Math.round(16 * STEP * 8000)
    expect(s.channels[0][at - 5]).toBe(0)
    expect(s.channels[0][at + 100]).toBeCloseTo(0.5 + 100 / 8000, 3)
  })
})

/** Pink-ish noise with a pulse, standing in for a band. */
function band(seconds: number, level: number): Float32Array[] {
  const rnd = random(5)
  let low = 0
  const x = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < x.length; i++) {
    low += 0.08 * (rnd() - 0.5 - low)
    x[i] = (low * 6 + (rnd() - 0.5) * 0.4) * level
  }
  return [x, x.slice()]
}
const loud = (c: Float32Array[]) => measureLoudness(c, SR).integrated
const scaled = (c: Float32Array[], db: number) => c.map((x) => x.map((v) => v * 10 ** (db / 20)))

describe('the mix', () => {
  it('measures the voice against the band in every section', () => {
    const p = song(true)
    const mono = take
    const seconds = 128 * STEP
    const voice = [mono.slice(0, seconds * SR), mono.slice(0, seconds * SR)]
    // Match them while someone is singing, then bury the chorus by 10 dB.
    const music = band(seconds, 0.2)
    const level = scaled(music, loud(voice) - loud(music))
    const half = Math.round(64 * STEP * SR)
    const uneven = voice.map((x) => x.map((v, i) => (i < half ? v : v * 10 ** (-10 / 20))))
    const even = sectionFacts(p, { sampleRate: SR, channels: voice }, { sampleRate: SR, channels: level })
    const buried = sectionFacts(p, { sampleRate: SR, channels: uneven }, { sampleRate: SR, channels: level })
    expect(Math.abs(even.voice!)).toBeLessThan(1)
    expect(Math.abs(even.sections[0].voice! - even.sections[1].voice!)).toBeLessThan(1.5)
    expect(buried.sections[1].voice! - even.sections[1].voice!).toBeCloseTo(-10, 0)
    expect(Math.abs(buried.sections[0].voice! - even.sections[0].voice!)).toBeLessThan(0.3)
  })
  it('says nothing about a voice on its own, or a band on its own', () => {
    const voice = { sampleRate: SR, channels: [take] }
    expect(sectionFacts(song(true), voice, null).voice).toBeNull()
    expect(sectionFacts(song(true), null, { sampleRate: SR, channels: band(20, 0.2) }).sections[0].voice).toBeUndefined()
    expect(sectionFacts(song(true), null, null).voice).toBeNull()
  })

  it('compares low and high with released songs', () => {
    // Noise shaped like the reference curve comes out even; a shelf on top shows up as what it is.
    const shaped = (tilt: (hz: number) => number) => {
      const rnd = random(9)
      const x = new Float32Array(SR)
      for (let k = 0; k < 200; k++) {
        const hz = 40 * (16000 / 40) ** (k / 200)
        // Partials are spread evenly by ear, so each stands for a wider band the higher it is.
        const a = 10 ** ((typicalAt(hz) + tilt(hz) + 10 * Math.log10(hz)) / 20)
        const ph = rnd() * 7
        for (let i = 0; i < x.length; i++) x[i] += a * Math.sin((2 * Math.PI * hz * i) / SR + ph)
      }
      return toneBalance([x], SR)!
    }
    const flat = shaped(() => 0)
    expect(Math.abs(flat.low)).toBeLessThan(1.5)
    expect(Math.abs(flat.high)).toBeLessThan(1.5)
    const boomy = shaped((hz) => (hz < 250 ? 8 : 0))
    expect(boomy.low - flat.low).toBeCloseTo(8, 0)
    expect(boomy.high - flat.high).toBeCloseTo(0, 0)
    expect(toneBalance([new Float32Array(SR)], SR)).toBeNull()
  })
  it('hears what is lost in mono', () => {
    const [x] = band(1, 0.5)
    const [y] = [band(1, 0.5)[0].slice().reverse()]
    expect(monoLoss([x, x])).toBeCloseTo(0, 5)
    expect(monoLoss([x, y])).toBeCloseTo(3, 0)
    expect(monoLoss([x, x.map((v) => -v)])).toBeGreaterThan(20)
  })
})

describe('the song on paper', () => {
  it('times the voice and the chorus', () => {
    const p = song(true)
    expect(shapeFacts(p)).toMatchObject({ firstVoice: 0, firstChorus: 64 * STEP, different: 2, repeats: 0 })
    expect(shapeFacts(p, [{ from: 3, to: 4, pitch: 60, drift: 0 }]).firstVoice).toBe(3)
    const again = normalizeProject({ ...p, slots: [...p.slots, { id: 'z', section: 'b' }] })
    expect(shapeFacts(again).repeats).toBeCloseTo(1 / 3)
  })
  it('reads the words', () => {
    const lyrics = `[Verse 1]
The kettle clicks off like a question
Nobody answers the phone
I leave the light on in the kitchen
So the house doesn't look so alone

[Chorus]
Kitchen radio
Kitchen radio

[Verse 2]
The driver knew my name
Nobody asked where I had been all of those evenings
The kitchen the kitchen the kitchen
The kitchen again

[Bridge]
`
    const f = wordFacts({ ...song(false), lyrics })!
    expect(f).toMatchObject({ lines: 10, titleSung: true, empty: ['Bridge'] })
    expect(f.often[0]).toEqual({ word: 'kitchen', times: 5 })
    expect(f.uneven[0]).toMatchObject({ section: 'Verse 2', line: 'Nobody asked where I had been all of those evenings', expected: 7 })
    // phone / alone, at least.
    expect(f.rhymed).toBeGreaterThanOrEqual(0.2)
    expect(f.rhymed).toBeLessThan(0.9)
    expect(wordFacts(song(false))).toBeNull()
    expect(paperFacts(song(false)).singing).toEqual([])
  })
})
