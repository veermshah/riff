import { CATALOG, type InstrumentId } from './instruments'
import { emptyProject, layout, MAX_BARS, MAX_PARTS, MAX_SECONDS, MAX_SECTIONS, newSlot, normalizeProject, stepSeconds, type Part, type Project, type Section } from './project'
import { midiToPitch, newId, STEPS_PER_BAR, type DrumSound, type Note } from './song'

// Turns a Standard MIDI File into a song: every track (or channel) becomes an
// instrument, everything lands on 16ths, and the timeline is cut into sections.

const MAX_BYTES = 5e6
const MAX_NOTES = 60000

interface RawNote { tick: number; end: number; key: number; velocity: number }
interface RawTrack { name: string; channel: number; program: number; notes: RawNote[] }

interface Parsed {
  /** Ticks per quarter note. */
  ppq: number
  title: string
  tracks: RawTrack[]
  tempos: { tick: number; bpm: number }[]
  key: string | null
  meter: [number, number]
  markers: { tick: number; text: string }[]
}

const broken = () => new Error("That file is damaged or isn't a MIDI file.")

/** Read the events of a .mid file. */
export function parseMidi(bytes: Uint8Array): Parsed {
  if (bytes.length > MAX_BYTES) throw new Error(`That MIDI file is ${Math.round(bytes.length / 1e6)} MB. Riff reads files up to ${MAX_BYTES / 1e6} MB, which is plenty for a song.`)
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  const byte = () => {
    if (at >= bytes.length) throw broken()
    return bytes[at++]
  }
  const varLength = () => {
    let n = 0
    for (let i = 0; i < 4; i++) {
      const b = byte()
      n = n * 128 + (b & 127)
      if (b < 128) return n
    }
    throw broken()
  }
  const id = () => {
    if (at + 8 > bytes.length) throw broken()
    const s = String.fromCharCode(...bytes.subarray(at, at + 4))
    const size = v.getUint32(at + 4)
    at += 8
    return { s, size }
  }
  const text = (n: number) => new TextDecoder('utf-8').decode(bytes.subarray(at, at + n)).replace(/[\0-\x1f]+/g, ' ').trim()

  // Some files wrap the MIDI data in a RIFF envelope.
  if (String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF') at = 20
  const head = id()
  if (head.s !== 'MThd' || head.size < 6 || at + head.size > bytes.length) throw broken()
  const division = v.getUint16(at + 4)
  at += head.size
  // Film timecode counts frames of a second; at 120 bpm half a second is a beat.
  const ppq = division & 0x8000 ? ((256 - (division >> 8)) * (division & 255)) / 2 : division
  if (!ppq) throw broken()

  const out: Parsed = { ppq, title: '', tracks: [], tempos: [], key: null, meter: [4, 4], markers: [] }
  let count = 0
  let metered = false
  for (let t = 0; at + 8 <= bytes.length; t++) {
    const chunk = id()
    const end = Math.min(bytes.length, at + chunk.size)
    if (chunk.s !== 'MTrk') {
      at = end
      continue
    }
    const byChannel = new Map<number, RawTrack>()
    const held = new Map<number, RawNote[]>()
    const programs = new Array<number>(16).fill(0)
    let [tick, status, name] = [0, 0, '']
    while (at < end) {
      tick += varLength()
      let first = byte()
      if (first < 128) {
        if (!status) throw broken()
        at--
      } else if (first < 0xf0) status = first
      if (first === 0xff) {
        const type = byte()
        const n = varLength()
        if (at + n > bytes.length) throw broken()
        if (type === 0x2f) { at = end; break }
        if (type === 3) name ||= text(n)
        if (type === 6) out.markers.push({ tick, text: text(n) })
        if (type === 0x51 && n === 3) out.tempos.push({ tick, bpm: 6e7 / Math.max(1, (bytes[at] << 16) | (bytes[at + 1] << 8) | bytes[at + 2]) })
        if (type === 0x58 && n >= 2 && !metered) {
          metered = true
          out.meter = [bytes[at], 2 ** bytes[at + 1]]
        }
        if (type === 0x59 && n >= 2 && !out.key) out.key = keyName(v.getInt8(at), bytes[at + 1] === 1)
        at += n
        continue
      }
      if (first === 0xf0 || first === 0xf7) {
        at += varLength()
        continue
      }
      first = status
      const [kind, channel] = [first >> 4, first & 15]
      const a = byte()
      const b = kind === 0xc || kind === 0xd ? 0 : byte()
      if (kind === 0xc) {
        programs[channel] = a & 127
        const mine = byChannel.get(channel)
        if (mine && !mine.notes.length) mine.program = a & 127
      } else if (kind === 9 && b > 0) {
        if (++count > MAX_NOTES) throw new Error(`That MIDI file has more than ${MAX_NOTES.toLocaleString('en')} notes, which is more than Riff can turn into a song.`)
        let mine = byChannel.get(channel)
        if (!mine) byChannel.set(channel, (mine = { name: '', channel, program: programs[channel], notes: [] }))
        const note: RawNote = { tick, end: -1, key: a & 127, velocity: (b & 127) / 127 }
        mine.notes.push(note)
        const slot = channel * 128 + note.key
        const waiting = held.get(slot)
        if (waiting) waiting.push(note)
        else held.set(slot, [note])
      } else if (kind === 8 || kind === 9) {
        const note = held.get(channel * 128 + (a & 127))?.shift()
        if (note) note.end = tick
      }
    }
    at = end
    for (const list of held.values()) for (const n of list) n.end = tick
    if (t === 0 && !byChannel.size) out.title = name
    for (const x of byChannel.values()) out.tracks.push({ ...x, name })
  }
  out.tempos.sort((a, b) => a.tick - b.tick)
  return out
}

const SHARPS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#']
const FLATS = ['C', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb']
const MINOR: Record<string, string> = { C: 'A', G: 'E', D: 'B', A: 'F#', E: 'C#', B: 'G#', 'F#': 'D#', 'C#': 'A#', F: 'D', Bb: 'G', Eb: 'C', Ab: 'F', Db: 'Bb', Gb: 'Eb', Cb: 'Ab' }

function keyName(sharps: number, minor: boolean): string | null {
  const major = (sharps >= 0 ? SHARPS : FLATS)[Math.abs(sharps)]
  return major ? `${minor ? MINOR[major] : major} ${minor ? 'minor' : 'major'}` : null
}

// How strongly each note of the scale is felt in major and minor keys (Krumhansl).
const MAJOR_FEEL = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR_FEEL = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

/** The key that fits how long each pitch sounds. */
export function guessKey(weights: number[]): string {
  const score = (feel: number[], tonic: number) => {
    const mean = weights.reduce((a, b) => a + b, 0) / 12
    const level = feel.reduce((a, b) => a + b, 0) / 12
    return feel.reduce((a, f, i) => a + (f - level) * (weights[(i + tonic) % 12] - mean), 0)
  }
  let best = { name: 'C major', score: -Infinity }
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [feel, mode] of [[MAJOR_FEEL, 'major'], [MINOR_FEEL, 'minor']] as const) {
      const s = score(feel, tonic)
      const names = mode === 'major' ? ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] : ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B']
      if (s > best.score) best = { name: `${names[tonic]} ${mode}`, score: s }
    }
  }
  return best.name
}

/** Riff's instrument for a General MIDI program: the same one, or its closest relative. */
export function instrumentFor(program: number, lowest = false): InstrumentId {
  const melodic = CATALOG.filter((d) => d.role !== 'drums')
  const same = melodic.filter((d) => d.gm === program)
  // The best recording there is. Synths differ too much from each other to swap one for a finer one.
  const exact = same.find((d) => d.kind === 'layered') ?? same.find((d) => d.kind === 'sampled') ?? same.find((d) => !d.studio) ?? same[0]
  if (exact) return exact.id
  const family = melodic.filter((d) => d.gm >> 3 === program >> 3)
  const near = family.sort((a, b) => Math.abs(a.gm - program) - Math.abs(b.gm - program))[0]
  if (near) return near.id
  return lowest ? 'studio-bass' : 'studio-piano'
}

/** Drum kits have programs too: jazz and brushes, electronic, 808. */
const kitFor = (program: number): InstrumentId => (program >= 32 && program < 48 ? 'kit-jazz' : program === 25 ? 'kit-808' : program === 24 ? 'kit-electro' : 'kit-studio')

/** The nearest of Riff's ten drum sounds. */
const DRUMS: Partial<Record<number, DrumSound>> = {
  35: 'kick', 36: 'kick', 37: 'rim', 38: 'snare', 39: 'clap', 40: 'snare', 41: 'tom', 42: 'hat', 43: 'tom', 44: 'hat', 45: 'tom', 46: 'openhat', 47: 'tom', 48: 'tom',
  49: 'crash', 50: 'tom', 51: 'ride', 52: 'crash', 53: 'ride', 54: 'hat', 55: 'crash', 56: 'cowbell', 57: 'crash', 59: 'ride', 69: 'hat', 70: 'hat', 75: 'rim', 76: 'rim', 77: 'rim',
  60: 'tom', 61: 'tom', 62: 'tom', 63: 'tom', 64: 'tom', 65: 'tom', 66: 'tom', 67: 'cowbell', 68: 'cowbell'
}

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`

export interface Imported {
  project: Project
  /** What was read, and what had to give, for the musician. */
  notes: string
}

export function importMidiFile(bytes: Uint8Array, fileName: string): Imported {
  const midi = parseMidi(bytes)
  const all = midi.tracks.filter((t) => t.notes.length)
  if (!all.length) throw new Error('There are no notes in that MIDI file.')
  const said: string[] = []

  // The tempo that lasts longest. Riff plays a song at one speed.
  const lastTick = Math.max(...all.flatMap((t) => [t.notes.reduce((a, n) => Math.max(a, n.end), 0)]))
  const spans = new Map<number, number>()
  const tempos = midi.tempos.length ? midi.tempos : [{ tick: 0, bpm: 120 }]
  tempos.forEach((t, i) => spans.set(t.bpm, (spans.get(t.bpm) ?? 0) + Math.max(0, (tempos[i + 1]?.tick ?? Math.max(lastTick, t.tick + 1)) - t.tick)))
  const exact = [...spans].sort((a, b) => b[1] - a[1])[0][0]
  // Outside Riff's range the same music is written at half or double speed.
  let perStep = midi.ppq / 4
  let bpm = exact
  while (bpm > 220) { bpm /= 2; perStep *= 2 }
  while (bpm < 40) { bpm *= 2; perStep /= 2 }
  bpm = Math.round(bpm)
  if (new Set(tempos.map((t) => Math.round(t.bpm))).size > 1) said.push(`The file changes speed; Riff plays all of it at ${bpm} bpm.`)
  if (midi.meter[0] / midi.meter[1] !== 1) said.push(`It is written in ${midi.meter[0]}/${midi.meter[1]}. Riff counts in 4/4, so bar lines won't match, but the notes are in the right place.`)

  // Busiest first when there are too many, but kept in the file's order.
  const kept = new Set([...all].sort((a, b) => b.notes.length - a.notes.length).slice(0, MAX_PARTS))
  const tracks = all.filter((t) => kept.has(t))
  if (all.length > tracks.length) said.push(`Riff holds ${MAX_PARTS} instruments, so the ${plural(all.length - tracks.length, 'track')} with the fewest notes stayed behind.`)

  const names = new Set<string>()
  const weights = new Array<number>(12).fill(0)
  let odd = 0
  const parts: (Part & { list: Note[] })[] = tracks.map((t) => {
    const drums = t.channel === 9
    const keys = t.notes.map((n) => n.key).sort((a, b) => a - b)
    const instrument = drums ? kitFor(t.program) : instrumentFor(t.program, keys[keys.length >> 1] < 48)
    const label = CATALOG.find((d) => d.id === instrument)!.label
    let name = (t.name || label).slice(0, 36)
    for (let k = 2; names.has(name); k++) name = `${(t.name || label).slice(0, 34)} ${k}`
    names.add(name)
    const list = t.notes.flatMap((n): Note[] => {
      const start = Math.round(n.tick / perStep)
      const velocity = Math.max(0.05, n.velocity)
      if (drums) {
        const pitch = DRUMS[n.key]
        if (!pitch) odd++
        return pitch ? [{ pitch, start, length: 1, velocity }] : []
      }
      const length = Math.max(1, Math.round((n.end - n.tick) / perStep))
      weights[n.key % 12] += length
      return [{ pitch: midiToPitch(n.key), start, length, velocity }]
    })
    return { id: newId(), name, instrument, volume: 0.7, muted: false, locked: false, list }
  })
  if (odd) said.push(`${plural(odd, 'percussion hit')} had no match in Riff's drum kits.`)

  // Bars that fit in the longest song Riff holds.
  const barSeconds = STEPS_PER_BAR * stepSeconds(bpm)
  // A last chord ringing a moment past the bar line doesn't need another bar.
  const wanted = Math.max(1, ...parts.map((p) => Math.ceil(p.list.reduce((a, n) => Math.max(a, n.start + 1, n.start + n.length - 2), 0) / STEPS_PER_BAR)))
  const bars = Math.min(wanted, Math.floor(MAX_SECONDS / barSeconds), MAX_SECTIONS * MAX_BARS)
  if (bars < wanted) said.push(`Only the first ${Math.round((bars * barSeconds) / 60)} minutes fit.`)

  const marks = midi.markers.map((m) => ({ bar: Math.round(m.tick / perStep / STEPS_PER_BAR), text: m.text })).filter((m) => m.text && m.bar < bars)
  const cuts = cutUp(bars, marks)
  const sections: Section[] = []
  const slots = []
  const seen = new Map<string, string>()
  for (const [i, { from, size, name }] of cuts.entries()) {
    const [start, end] = [from * STEPS_PER_BAR, (from + size) * STEPS_PER_BAR]
    const notes: Section['notes'] = {}
    for (const p of parts) {
      const mine = p.list.flatMap((n): Note[] => {
        const stop = n.start + n.length
        if (n.start >= end || stop <= start) return []
        // A long note is struck again where the next section starts, unless only its tail is left.
        if (n.start < start && stop - start < 4) return []
        const at = Math.max(n.start, start)
        return [{ ...n, start: at - start, length: Math.min(stop, end) - at }]
      })
      if (mine.length) notes[p.id] = mine
    }
    // Music that comes back is one section used twice, so changing it changes both.
    const same = JSON.stringify([size, name ?? '', notes])
    let section = seen.get(same)
    if (!section) {
      section = `s${newId().slice(1)}`
      seen.set(same, section)
      sections.push({ id: section, name: name ?? `Part ${sections.length + 1}`, kind: 'other', bars: size, notes })
    }
    slots.push({ ...newSlot(section), id: `p${newId().slice(1)}${i}` })
  }

  const key = midi.key ?? guessKey(weights)
  const title = (midi.title && !/^(untitled|track ?\d*|tempo.*|conductor.*)$/i.test(midi.title) ? midi.title : fileName).slice(0, 80) || 'Imported song'
  const project = normalizeProject({
    ...emptyProject(), title, bpm, key, sections: sections.map(({ kind: _k, ...s }) => s), slots, parts: parts.map(({ list: _l, ...p }) => p)
  })
  const read = `Read ${plural(project.parts.length, 'instrument')} and ${plural(layout(project).length, 'section')} from the file, at ${bpm} bpm in ${key}${midi.key ? '' : ' (my best guess)'}.`
  return { project, notes: [read, ...said].join(' ') }
}

/** Where the sections go: at the file's own markers when it has them, else every eight or sixteen bars. */
function cutUp(bars: number, marks: { bar: number; text: string }[]): { from: number; size: number; name: string | null }[] {
  const names = new Map<number, string>()
  for (const m of marks) if (!names.has(m.bar)) names.set(m.bar, m.text.slice(0, 40))
  const starts = [...new Set([0, ...names.keys()])].sort((a, b) => a - b)
  const size = bars > 8 * (MAX_SECTIONS - 4) || starts.length > 8 ? MAX_BARS : 8
  const cut = (use: number[], max: number) => use.flatMap((from, i) => {
    const to = use[i + 1] ?? bars
    const out = []
    for (let at = from; at < to; at += max) out.push({ from: at, size: Math.min(max, to - at), name: at === from ? (names.get(from) ?? null) : null })
    return out
  })
  const marked = cut(starts, size)
  return marked.length <= MAX_SECTIONS ? marked : cut([0], MAX_BARS)
}
