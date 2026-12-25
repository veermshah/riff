import { describe, expect, it } from 'vitest'
import { songToMidi } from '../src/shared/midi'
import { guessKey, importMidiFile, instrumentFor, parseMidi } from '../src/shared/midiImport'
import { flatten, layout } from '../src/shared/project'
import { normalizeSong, type Note } from '../src/shared/song'

const u32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]
const file = (format: number, ppq: number, ...tracks: number[][]) => Uint8Array.from([
  ...[...'MThd'].map((c) => c.charCodeAt(0)), ...u32(6), 0, format, 0, tracks.length, ppq >> 8, ppq & 255,
  ...tracks.flatMap((t) => [...[...'MTrk'].map((c) => c.charCodeAt(0)), ...u32(t.length + 4), ...t, 0, 0xff, 0x2f, 0])
])
const tempo = (bpm: number) => { const us = Math.round(6e7 / bpm); return [0, 0xff, 0x51, 3, us >> 16, (us >> 8) & 255, us & 255] }

describe('importMidiFile', () => {
  it('reads back what Riff writes', () => {
    const note = (pitch: string, start: number, length = 2): Note => ({ pitch, start, length, velocity: 0.8 })
    const song = normalizeSong({
      title: 'Round trip', bpm: 93, bars: 4, tracks: [
        { id: 'a', name: 'Beat', instrument: 'kit-808', notes: [note('kick', 0, 1), note('snare', 4, 1), note('hat', 6, 1), note('kick', 63, 1)] },
        { id: 'b', name: 'Low', instrument: 'finger-bass', notes: [note('E1', 0, 4), note('G1', 16, 7)] },
        { id: 'c', name: 'Chords', instrument: 'piano', notes: [note('C4', 0, 16), note('E4', 0, 16), note('G4', 0, 16)] }
      ]
    })
    const { project, notes } = importMidiFile(songToMidi(song), 'x')
    expect([project.title, project.bpm]).toEqual(['Round trip', 93])
    expect(project.parts.map((p) => [p.name, p.instrument])).toEqual([['Beat', 'kit-studio'], ['Low', 'studio-bass'], ['Chords', 'studio-piano']])
    const strip = (list: Note[]) => list.map((n) => [n.pitch, n.start, n.length])
    expect(flatten(project).tracks.map((t) => strip(t.notes))).toEqual(song.tracks.map((t) => strip(t.notes)))
    expect(notes).toContain('3 instruments')
  })

  it('splits one track by channel, follows running status, rounds to 16ths and reads the key', () => {
    const { project } = importMidiFile(file(0, 480, [
      ...tempo(120), 0, 0xff, 0x59, 2, 0xfd, 1, // three flats, minor
      0, 0xc0, 73, 0, 0xc1, 33,
      5, 0x90, 72, 100, 0, 0x91, 36, 90, 0x81, 0x6b, 0x80, 72, 0, // a hair late, about a quarter of a beat short
      0x10, 0x90, 74, 100, 0x78, 74, 0, // same status byte left out; velocity 0 lets go
      0, 0x81, 36, 0
    ]), 'My tune')
    expect(project.title).toBe('My tune')
    expect(project.key).toBe('C minor')
    expect(project.parts.map((p) => p.instrument)).toEqual(['flute', 'studio-bass'])
    expect(flatten(project).tracks[0].notes.map((n) => [n.pitch, n.start])).toEqual([['C5', 0], ['D5', 2]])
  })

  it('cuts a long file into sections and uses a repeat only once', () => {
    const bar = [0, 0x90, 60, 90, 0x83, 0x60, 0x80, 60, 0, 0x8b, 0x20, 0x90, 64, 90, 0, 0x80, 64, 0]
    const { project } = importMidiFile(file(1, 480, [...tempo(100)], Array.from({ length: 40 }, () => bar).flat()), 'Long')
    expect(layout(project).at(-1)!.to / 16).toBeGreaterThanOrEqual(40)
    expect(project.sections.every((s) => s.bars <= 16)).toBe(true)
    expect(project.sections.length).toBeLessThan(project.slots.length)
  })

  it('uses markers as section names and keeps extreme tempos in range', () => {
    const mark = (delta: number[], s: string) => [...delta, 0xff, 6, s.length, ...[...s].map((c) => c.charCodeAt(0))]
    const { project, notes } = importMidiFile(file(1, 96, [...tempo(240), ...mark([0], 'Verse'), ...mark([0x8c, 0], 'Chorus')], [0, 0x90, 60, 90, 0x98, 0, 0x80, 60, 0]), 'Fast')
    expect(project.bpm).toBe(120)
    expect(project.sections.map((s) => [s.name, s.kind])).toEqual([['Verse', 'verse'], ['Chorus', 'chorus']])
    expect(notes).toContain('120 bpm')
  })

  it('refuses files that are broken, empty or absurd', () => {
    expect(() => importMidiFile(Uint8Array.from([1, 2, 3]), 'x')).toThrow(/damaged/)
    expect(() => importMidiFile(file(1, 480, [...tempo(100)]), 'x')).toThrow(/no notes/)
    expect(() => importMidiFile(new Uint8Array(6e6), 'x')).toThrow(/6 MB/)
    expect(() => importMidiFile(file(0, 480, [0, 0x90, 60, 90]).slice(0, 25), 'x')).toThrow(/damaged/)
    const many = Array.from({ length: 60001 }, () => [0, 0x90, 60, 90]).flat()
    expect(() => parseMidi(file(0, 480, many))).toThrow(/60,000 notes/)
  })
})

it('hears the key of a scale', () => {
  const weigh = (notes: number[]) => Array.from({ length: 12 }, (_, i) => notes.filter((n) => n % 12 === i).length)
  expect(guessKey(weigh([0, 4, 7, 0, 4, 7, 5, 9, 0, 7, 11, 2, 0]))).toBe('C major')
  expect(guessKey(weigh([9, 0, 4, 9, 0, 4, 2, 5, 9, 4, 8, 11, 9]))).toBe('A minor')
})

it('finds an instrument for every General MIDI program', () => {
  expect([0, 26, 40, 73, 81].map((p) => instrumentFor(p))).toEqual(['studio-piano', 'jazz-guitar', 'violin', 'flute', 'saw-lead'])
  for (let p = 0; p < 128; p++) expect(instrumentFor(p)).toBeTruthy()
})
