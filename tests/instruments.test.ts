import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CATALOG, GM_NAMES, instrumentDef, instrumentGroups, sampleFiles, sampleGainDb, sampleNoteName, sampleNotes, strengthOf, type InstrumentDef } from '@shared/instruments'
import { DRUM_SOUNDS, INSTRUMENTS, normalizeSong } from '@shared/song'
import { songToMidi } from '@shared/midi'
import { instrumentFor } from '@shared/midiImport'
import { instrumentGuide, SONG_RESPONSE_SCHEMA } from '@shared/composer'

const samples = join(__dirname, '../src/renderer/public/samples')
const all: readonly InstrumentDef[] = CATALOG

describe('instrument catalog', () => {
  it('keeps the original six synths so saved songs sound the same', () => {
    for (const id of ['drums', 'bass', 'lead', 'pad', 'pluck', 'keys']) {
      const def = instrumentDef(id)
      expect(def.id).toBe(id)
      expect(def.kind === 'synth' || (def.kind === 'kit' && def.sounds === null)).toBe(true)
    }
  })

  it('has unique ids, valid GM programs and a picker group for everything', () => {
    expect(new Set(INSTRUMENTS).size).toBe(INSTRUMENTS.length)
    expect(INSTRUMENTS.length).toBeGreaterThan(60)
    for (const d of CATALOG) if (d.kind !== 'kit') expect(d.gm).toBeGreaterThanOrEqual(0)
    expect(instrumentGroups().flatMap((g) => g.items).length).toBe(CATALOG.length)
  })

  it('has every sample file on disk', () => {
    const missing: string[] = []
    for (const d of CATALOG) {
      if (d.kind === 'sampled') {
        expect(GM_NAMES).toContain(d.sample)
        for (const m of sampleNotes(d)) {
          const f = join(samples, d.sample, `${sampleNoteName(m)}.mp3`)
          if (!existsSync(f)) missing.push(f)
        }
        expect(Number.isFinite(sampleGainDb(d.id))).toBe(true)
      }
      if (d.kind === 'kit' && d.sounds) {
        expect(Object.keys(d.sounds).sort()).toEqual([...DRUM_SOUNDS].sort())
        for (const f of Object.values(d.sounds)) if (!existsSync(join(samples, 'drums', `${f}.wav`))) missing.push(f)
      }
      if (d.kind === 'hits') expect(Object.keys(d.hits).sort()).toEqual([...DRUM_SOUNDS].sort())
      for (const f of sampleFiles(d)) if (!existsSync(join(samples, f))) missing.push(f)
    }
    expect(missing).toEqual([])
    expect(existsSync(join(samples, 'CREDITS.md'))).toBe(true)
  })

  it('names sample files with flats', () => {
    expect(sampleNoteName(60)).toBe('C4')
    expect(sampleNoteName(63)).toBe('Eb4')
    expect(sampleNoteName(21)).toBe('A0')
  })
})

describe('studio instruments', () => {
  const studio = all.filter((d) => d.studio)

  it('are all there, listed first in their group', () => {
    expect(studio.map((d) => `${d.id}: ${d.label}`).sort()).toEqual([
      'chamber-strings: Chamber Strings', 'crunch-guitar: Crunch Guitar', 'dark-pad: Dark Pad', 'felt-piano: Felt Piano', 'folk-guitar: Folk Guitar',
      'glass-bells: Glass Bells', 'indie-guitar: Indie Guitar', 'kit-garage: Garage Kit', 'kit-lofi: Dusty Kit', 'kit-pop: Pop Kit', 'kit-studio: Studio Kit',
      'kit-trap: Trap Kit', 'pulse-bass: Pulse Bass', 'rhodes: Rhodes', 'soft-lead: Soft Lead', 'studio-bass: Studio Bass', 'studio-piano: Studio Piano',
      'sub-808: 808 Bass', 'warm-poly: Warm Poly'
    ])
    for (const { items } of instrumentGroups()) {
      const older = items.findIndex((d) => !d.studio)
      if (older >= 0) expect(items.slice(older).some((d) => d.studio)).toBe(false)
    }
    expect(instrumentGroups()[0].items.map((d) => d.id).slice(4, 7)).toEqual(['kit-pop', 'drums', 'kit-acoustic'])
  })

  it('give imported MIDI files the best recordings, and the synths they always had', () => {
    expect([0, 4, 25, 27, 29, 33, 38, 39, 48, 80, 89, 90].map((gm) => instrumentFor(gm))).toEqual([
      'studio-piano', 'rhodes', 'folk-guitar', 'indie-guitar', 'crunch-guitar', 'studio-bass', 'analog-bass', 'rubber-bass', 'chamber-strings', 'square-lead', 'warm-pad', 'poly-pad'
    ])
  })

  it('say what every instrument is good for in at most eight words', () => {
    for (const d of all) {
      expect(d.about, d.id).toBeTruthy()
      expect(d.about!.split(/\s+/).length, d.about).toBeLessThanOrEqual(8)
    }
    expect(new Set(all.map((d) => d.about)).size).toBe(all.length)
  })

  it('play harder recordings for harder notes', () => {
    expect([0.05, 0.5, 0.51, 0.8, 0.81, 1].map((v) => strengthOf(v, 3))).toEqual([0, 0, 1, 1, 2, 2])
    expect([0.6, 0.61].map((v) => strengthOf(v, 2))).toEqual([0, 1])
    expect(strengthOf(0.1, 1)).toBe(0)
  })

  it('are recorded closely enough that no note is stretched far', () => {
    for (const d of studio) {
      if (d.kind !== 'layered') continue
      expect(d.release).toBeGreaterThan(0)
      for (let m = d.home[0]; m <= d.home[1]; m++) expect(Math.min(...d.notes.map((n) => Math.abs(n - m))), `${d.id} ${m}`).toBeLessThanOrEqual(3)
    }
  })

  it('have exactly the files they need, and load quickly', () => {
    let total = 0
    for (const d of studio) {
      const files = sampleFiles(d)
      if (d.kind === 'synth') { expect(files).toEqual([]); continue }
      expect(readdirSync(join(samples, d.id)).map((f) => `${d.id}/${f}`).sort()).toEqual([...files].sort())
      const size = files.reduce((a, f) => a + statSync(join(samples, f)).size, 0)
      expect(size, d.id).toBeLessThan(5e6)
      total += size
    }
    expect(total).toBeLessThan(30e6)
  })

  it('have drums that start on time, never clip and end in silence', () => {
    for (const d of studio) {
      if (d.kind !== 'hits') continue
      // Real drummers never hit a hat or a snare the same way twice.
      for (const sound of ['hat', 'snare'] as const) for (const n of d.hits[sound]) expect(n).toBeGreaterThan(1)
      for (const f of sampleFiles(d)) {
        const b = readFileSync(join(samples, f))
        const channels = b.readUInt16LE(22)
        expect([b.toString('latin1', 0, 4), b.readUInt32LE(24), b.readUInt16LE(34)], f).toEqual(['RIFF', 44100, 16])
        const at = (i: number) => Math.abs(b.readInt16LE(44 + i * 2))
        const n = (b.length - 44) / 2
        let peak = 0
        for (let i = 0; i < n; i++) peak = Math.max(peak, at(i))
        expect(peak, f).toBeLessThan(32500)
        let start = 0
        while (at(start) < peak * 0.0316) start++
        expect(start / channels / 44.1, f).toBeLessThan(3)
        for (let i = n - 100; i < n; i++) expect(at(i), f).toBeLessThan(peak * 0.0032 + 2)
      }
    }
  })
})

describe('songs with new instruments', () => {
  const song = normalizeSong({
    bars: 1,
    tracks: [
      { name: 'Kit', instrument: 'kit-acoustic', notes: [{ pitch: 'ride', start: 0, length: 1, velocity: 1 }, { pitch: 'C4', start: 2, length: 1, velocity: 1 }] },
      { name: 'Upright', instrument: 'upright-bass', notes: [{ pitch: 'C2', start: 0, length: 4, velocity: 1 }, { pitch: 'G2', start: 0, length: 4, velocity: 1 }] },
      { name: 'Piano', instrument: 'piano', notes: [{ pitch: 'C4', start: 0, length: 4, velocity: 1 }, { pitch: 'E4', start: 0, length: 4, velocity: 1 }] },
      { name: 'Old', instrument: 'pad', notes: [] }
    ]
  })

  it('keeps instruments, treats kits as drums and sampled basses as one note at a time', () => {
    expect(song.tracks.map((t) => t.instrument)).toEqual(['kit-acoustic', 'upright-bass', 'piano', 'pad'])
    expect(song.tracks[0].notes.map((n) => n.pitch)).toEqual(['ride'])
    expect(song.tracks[1].notes.map((n) => n.pitch)).toEqual(['C2'])
    expect(song.tracks[2].notes).toHaveLength(2)
  })

  it('exports kits on the drum channel and sampled instruments with their GM program', () => {
    const bytes = Array.from(songToMidi(song))
    const hasSeq = (seq: number[]) => bytes.some((_, i) => seq.every((b, j) => bytes[i + j] === b))
    expect(hasSeq([0x99, 51])).toBe(true) // ride on channel 10
    expect(hasSeq([0xc0, GM_NAMES.indexOf('acoustic_bass')])).toBe(true)
    expect(hasSeq([0xc1, GM_NAMES.indexOf('acoustic_grand_piano')])).toBe(true)
  })

  it('lets the composer choose every instrument', () => {
    const guide = instrumentGuide()
    for (const id of INSTRUMENTS) expect(guide).toContain(` ${id}${instrumentDef(id).studio ? '*' : ''} (`)
    const tracks = SONG_RESPONSE_SCHEMA.properties.song.properties.tracks
    expect(tracks.items.properties.instrument.enum).toEqual([...INSTRUMENTS])
  })
})
