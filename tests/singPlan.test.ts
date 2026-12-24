import { describe, expect, it, vi } from 'vitest'
import type { AiContext } from '../src/shared/claude'

const ask = vi.hoisted(() => ({ prompts: [] as string[], answers: [] as unknown[] }))
vi.mock('../src/shared/claude', async (real) => ({
  ...(await real<object>()),
  callJson: async (_ai: AiContext, req: { messages: { content: string }[] }) => {
    ask.prompts.push(req.messages.at(-1)!.content)
    return ask.answers.length ? { ok: true, data: ask.answers.shift() } : { ok: false, error: 'No answer' }
  }
}))

import { writeLyrics } from '../src/shared/lyrics'
import { addSection, emptyProject, newSection, stepSeconds, updateSection, type Project } from '../src/shared/project'
import { FAST, isFast, lineBars, lyricRoom, misfits, singPlan } from '../src/shared/singPlan'
import type { Note } from '../src/shared/song'
import { countSyllables, splitWord } from '../src/shared/syllables'

const ai = { onProgress: () => {} } as unknown as AiContext
const note = (start: number, length = 2, pitch = 'C4'): Note => ({ pitch, start, length, velocity: 0.8 })

function song(lyrics: string, { bpm = 84, bars = 8, melody = [] as Note[] } = {}): Project {
  let p: Project = { ...emptyProject(), bpm, lyrics }
  p = updateSection(p, p.sections[0].id, { name: 'Verse', bars })
  if (!melody.length) return p
  return {
    ...p, parts: [{ id: 'v', name: 'Vocal', instrument: 'lead', volume: 0.8, muted: false, locked: false }],
    sections: p.sections.map((s) => ({ ...s, notes: { v: melody } }))
  }
}

describe('syllables', () => {
  it('counts them the way they are sung', () => {
    const lines: [string, number][] = [
      ['Streetlights hum a song I almost know', 9], ['Your jacket still hangs by the door', 8], ["I couldn't say it, but I tried", 8],
      ['Everything we loved', 5], ['Being quiet, creating chaos', 9], ['Whispered names and wanted boxes', 8], ['(ooh) half-light — again', 5]
    ]
    for (const [line, n] of lines) expect([line, countSyllables(line)]).toEqual([line, n])
  })
  it('splits words into pieces that make up the word again', () => {
    for (const w of ['something', 'table,', 'little', "didn't", 'rhythm', 'create', 'yesterday', '(remember)', 'heartbreak', 'fire', 'awesome', 'beautiful']) {
      expect(splitWord(w).join('')).toBe(w)
      expect([w, splitWord(w).length]).toEqual([w, Math.max(1, countSyllables(w))])
    }
    expect(splitWord('heartbreak')).toEqual(['heart', 'break'])
    expect(splitWord('create')).toEqual(['cre', 'ate'])
  })
})

describe('singing to a melody', () => {
  it('gives every syllable its own note, line by line', () => {
    // Two phrases of 7 and 6 notes with a breath between them.
    const melody = [...Array.from({ length: 7 }, (_, i) => note(i * 4, 3)), ...Array.from({ length: 6 }, (_, i) => note(40 + i * 4, 4, 'E4'))]
    const [a, b] = singPlan(song('[Verse]\nStreetlights hum a song tonight\nI wait here by the door', { melody }))
    expect(a.syllables.map((s) => [s.text, s.from])).toEqual([['Street', 0], ['lights', 4], ['hum', 8], ['a', 12], ['song', 16], ['to', 20], ['night', 24]])
    expect(b.syllables.map((s) => s.from)).toEqual([40, 44, 48, 52, 56, 60])
    expect(b.syllables[0].midi).toBe(64)
    expect(a.onMelody).toBe(true)
  })
  it('keeps to the phrases when the counts are off, holding or repeating notes', () => {
    const melody = [...Array.from({ length: 8 }, (_, i) => note(i * 2)), ...Array.from({ length: 5 }, (_, i) => note(32 + i * 4, 4))]
    const [a, b] = singPlan(song('[Verse]\nOver the water I go\nAnother long night without you', { melody }))
    expect([a.from, a.to, a.syllables.length]).toEqual([0, 16, 7])
    expect([b.from, b.to, b.syllables.length]).toEqual([32, 52, 8])
    // Nothing overlaps or runs backwards.
    for (const l of [a, b]) l.syllables.forEach((s, i) => { expect(s.to).toBeGreaterThan(s.from); if (i) expect(s.from).toBeGreaterThanOrEqual(l.syllables[i - 1].to - 1e-9) })
  })
  it('leaves notes alone that no words were written for', () => {
    const melody = [...Array.from({ length: 5 }, (_, i) => note(i * 4, 4)), ...Array.from({ length: 24 }, (_, i) => note(32 + i * 2))]
    const [only, ...rest] = singPlan(song('[Verse]\nI wait for the rain', { melody }))
    expect(rest).toEqual([])
    expect([only.from, only.to]).toEqual([0, 20])
  })
})

describe('without a melody', () => {
  it('suggests a rhythm that starts lines on the bar and is easy to sing at any tempo', () => {
    for (const bpm of [60, 72, 84, 100, 120, 140, 170]) {
      const lines = singPlan(song('[Verse]\nStreetlights hum a song I knew once\nYour jacket hangs behind the door\nThe kettle sings, the rain comes slow\nI do not wait here any more', { bpm }))
      expect(lines.map((l) => l.from % 16)).toEqual([0, 0, 0, 0])
      for (const l of lines) {
        expect([bpm, l.pace <= FAST]).toEqual([bpm, true])
        expect(l.syllables).toHaveLength(8)
        // Time to breathe before the next line.
        expect(l.from + 32 - l.to).toBeGreaterThanOrEqual(1)
      }
    }
  })
  it('says when a line has more words than time', () => {
    const [ok, fast] = singPlan(song('[Verse]\nI wait for the rain\nEverybody keeps on telling me that nothing ever really stays the same around here anyway', { bpm: 120, bars: 4 }))
    expect([isFast(ok), isFast(fast)]).toEqual([false, true])
    expect(fast.room).toBeLessThan(fast.syllables.length)
  })
})

describe('room for words', () => {
  it('counts lines and syllables from the tempo, or from the melody where there is one', () => {
    expect([60, 84, 120, 170].map(lineBars)).toEqual([1, 2, 2, 4])
    let p = song('', { bpm: 84 })
    p = addSection(p, newSection('Intro', 4), 0)
    const [intro, verse] = lyricRoom(p)
    expect([intro.quiet, verse.quiet, verse.lines.length]).toEqual([true, false, 4])
    expect(verse.lines[0].max * 1.5).toBeLessThan(2 * 16 * stepSeconds(84) * 5)
    const melody = [...Array.from({ length: 7 }, (_, i) => note(i * 4, 3)), ...Array.from({ length: 6 }, (_, i) => note(40 + i * 4, 4))]
    expect(lyricRoom(song('', { melody }))[0].lines.map((l) => l.ideal)).toEqual([7, 6])
  })
  it('sends lines back that cannot be sung in time, and leaves the musician’s own', async () => {
    const long = 'Everybody in the city keeps on telling me that nothing ever really stays the same'
    const mine = 'I was only ever trying to be somebody that you could have been proud of anyway'
    const p = song(`[Verse]\n${mine}`, { bpm: 110 })
    const room = lyricRoom(p)
    ask.prompts.length = 0
    ask.answers = [
      { message: 'Done.', sections: [{ label: 'Verse', lines: [{ text: mine, mine: true }, { text: long, mine: false }, { text: 'The rain comes slow', mine: false }] }] },
      { lines: [{ number: 1, text: 'They say nothing stays the same in this whole entire town tonight my friend' }] },
      { lines: [{ number: 1, text: 'They say nothing stays the same' }, { number: 9, text: 'x' }] }
    ]
    const res = await writeLyrics(ai, { lyrics: p.lyrics, instruction: 'finish it', keepMine: true, song: { title: 'T', bpm: 110, key: 'C major', tracks: [] }, room })
    if (!res.ok) throw new Error(res.error)
    expect(ask.prompts[0]).toMatch(/Verse: 8 bars, 17 seconds\. Room for 4 lines of about 7 syllables, never more than 11/)
    expect(ask.prompts[1]).toContain(`"${long}" has ${countSyllables(long)} syllables`)
    expect(ask.prompts[1]).not.toContain(`"${mine}" has`)
    expect(res.sections[0].lines.map((l) => l.text)).toEqual([mine, 'They say nothing stays the same', 'The rain comes slow'])
    expect(misfits(res.sections, room, 110).map((m) => m.text)).toEqual([mine])
  })
  it('rewrites only the lines it was asked to make easier', async () => {
    ask.answers = [{ message: 'Shorter now.', sections: [{ label: 'Verse', lines: [{ text: 'Short one' }, { text: 'Changed by accident' }] }] }]
    const res = await writeLyrics(ai, {
      lyrics: '[Verse]\nA very very long line that nobody can sing\nKeep this line', instruction: 'easier', keepMine: false, easier: ['A very very long line that nobody can sing'],
      song: { title: 'T', bpm: 110, key: 'C major', tracks: [] }
    })
    expect(res.ok && res.missing).toEqual(['Keep this line'])
  })
})
