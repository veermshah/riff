import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { carve, type Value } from '@shared/onnxCarve'
import { emptyProject, type Project } from '@shared/project'
import { singPlan } from '@shared/singPlan'
import { guideLines, scoreOf } from '@shared/vocals/guide'
import { Pronouncer, pack } from '@shared/vocals/pronounce'
import { VOICE_RATE, breaths, melodyOf, singPhrase, spell, type ScoreSyllable, type Speaker } from '@shared/vocals/singer'
import { octaveFor } from '@shared/vocals/cast'
import { detectPitch } from '@shared/vocals/pitch'
import { findNotes, measureNote } from '@shared/vocals/notes'

const words = new Pronouncer(gunzipSync(readFileSync('src/renderer/src/assets/words.bin')).toString('latin1'))
const spoken = (w: string) => words.say(w).map((s) => s.phonemes.join(' ') + (s.stress || '')).join(' | ')

describe('how words sound', () => {
  it('knows words, their syllables and their stress', () => {
    expect(spoken('memory')).toBe('M EH1 | M ER | IY')
    expect(spoken('tonight')).toBe('T AH | N AY T1')
    expect(spoken('through')).toBe('TH R UW1')
    expect(spoken('Another,')).toBe('AH | N AH1 | DH ER')
    expect(spoken("don't")).toBe('D OW N T1')
    expect(spoken('Don’t')).toBe('D OW N T1')
  })
  it('builds words it has never seen', () => {
    expect(spoken('streetlights')).toBe('S T R IY T1 | L AY T S2')
    expect(spoken("walkin'")).toBe('W AO1 | K IH N')
    expect(spoken('heartbeats')).toBe('HH AA R T1 | B IY T S2')
    expect(spoken('24')).toBe('T UW1 | F AO R1')
    expect(words.say('blorptastic').length).toBeGreaterThan(2)
    expect(words.say('...')).toEqual([])
  })
  it('still says something without the dictionary, and packs without loss', () => {
    expect(new Pronouncer().say('love')).toEqual([{ phonemes: ['L', 'AH', 'V'], stress: 1 }])
    const p = new Pronouncer(pack([['ab', ['AE1', 'B']], ['aba', ['AE1', 'B', 'AH0']], ['b', ['B', 'IY1']]]))
    expect(p.say('aba')).toEqual([{ phonemes: ['AE'], stress: 1 }, { phonemes: ['B', 'AH'], stress: 0 }])
  })
})

function song(lyrics: string, notes: [string, number, number][]): Project {
  const p = emptyProject()
  return {
    ...p, bpm: 120, lyrics, parts: [{ id: 'v', name: 'Vocal', instrument: 'keys', volume: 1, muted: false, locked: false }],
    sections: [{ ...p.sections[0], name: 'Verse', notes: { v: notes.map(([pitch, start, length]) => ({ pitch, start, length, velocity: 0.8 })) } }]
  }
}

describe('what the guide voice sings', () => {
  it('is the plan the lyrics on screen follow', () => {
    const p = song('[Verse]\nTonight the city burns\nForget about it all', [
      ['C4', 0, 2], ['D4', 2, 2], ['E4', 4, 2], ['F4', 6, 2], ['E4', 8, 2], ['C4', 10, 6], ['C4', 32, 2], ['D4', 34, 2], ['E4', 36, 2], ['F4', 38, 2], ['E4', 40, 2], ['C4', 42, 6]
    ])
    const plan = singPlan(p)
    const lines = guideLines(p).map((l) => scoreOf(l, words))
    expect(lines).toHaveLength(2)
    lines.forEach((line, i) => {
      expect(line).toHaveLength(plan[i].syllables.length)
      line.forEach((s, k) => {
        expect(s.notes[0].from).toBeCloseTo(plan[i].syllables[k].from * 0.125, 6)
        expect(s.notes.at(-1)!.to).toBeCloseTo(plan[i].syllables[k].to * 0.125, 6)
        expect(s.notes[0].midi).toBe(plan[i].syllables[k].midi)
      })
    })
    expect(lines[0].map((s) => s.begins)).toEqual([true, false, true, true, false, true])
  })
  it('moves with the notes under a held syllable', () => {
    const [line] = guideLines(song('[Verse]\nfly', [['C4', 0, 4], ['E4', 4, 4], ['D4', 8, 8]]))
    expect(scoreOf(line, words)).toMatchObject([{ phonemes: ['F', 'L', 'AY'], notes: [{ midi: 60, from: 0, to: 0.5 }, { midi: 64, from: 0.5, to: 1 }, { midi: 62, from: 1, to: 2 }] }])
  })
  it('spreads a word that is counted differently', () => {
    const n = (from: number, to: number) => [{ midi: 60, from, to }]
    const held = scoreOf([{ text: 'love', syllables: [n(0, 1), n(1, 2)] }], words)
    expect(held).toHaveLength(1)
    expect(held[0].notes).toHaveLength(2)
    const shared = scoreOf([{ text: 'memory', syllables: [n(0, 1), n(1, 4)] }], words)
    expect(shared.map((s) => [s.notes[0].from, s.notes[0].to])).toEqual([[0, 1], [1, 2.5], [2.5, 4]])
  })
  it('waits for a melody', () => {
    expect(guideLines(song('[Verse]\nla la la', []))).toEqual([])
  })
})

describe('carving a model', () => {
  const bytes = (no: number, body: number[]) => [no * 8 + 2, ...(body.length > 127 ? [(body.length & 127) | 128, body.length >> 7] : [body.length]), ...body]
  const name = (no: number, s: string) => bytes(no, [...Buffer.from(s)])
  const node = (needs: string[], makes: string[], op: string) => bytes(1, [...needs.flatMap((x) => name(1, x)), ...makes.flatMap((x) => name(2, x)), ...name(4, op)])
  // words -> A -> lengths -> B(with stored w) -> pitch -> C -> sound
  const graph = [
    ...node(['words'], ['lengths'], 'A'), ...node(['lengths', 'w'], ['pitch'], 'B'), ...node(['pitch', 'words'], ['sound'], 'C'),
    ...name(2, 'g'), ...bytes(5, [...name(8, 'w'), ...name(9, 'stored')]), ...bytes(5, [...name(8, 'unused'), ...name(9, 'gone')]), ...bytes(11, name(1, 'words')), ...bytes(12, name(1, 'sound'))
  ]
  const model = Uint8Array.from([8, 9, ...bytes(7, graph), ...bytes(8, [16, 20])])
  const v = (n: string): Value => ({ name: n, type: 'float32', shape: [1, null] })
  const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(s)

  it('keeps what is needed, and nothing else', () => {
    const front = carve(model, [v('words')], [v('lengths')])
    expect(has(front, 'pitch')).toBe(false)
    expect(has(front, 'stored')).toBe(false)
    const back = carve(model, [v('words'), v('pitch')], [v('sound')])
    expect([has(back, 'lengths'), has(back, 'stored'), has(back, 'sound')]).toEqual([false, false, true])
    const middle = carve(model, [v('lengths')], [v('pitch')])
    expect([has(middle, 'stored'), has(middle, 'gone'), has(middle, 'words')]).toEqual([true, false, false])
    // Still a model: it can be carved again, and what surrounds the graph is untouched.
    expect([...middle.slice(0, 2), ...middle.slice(-4)]).toEqual([8, 9, 66, 2, 16, 20])
    expect(has(carve(back, [v('pitch'), v('words')], [v('sound')]), 'sound')).toBe(true)
  })
  it('refuses names the model does not have, and damaged files', () => {
    expect(() => carve(model, [v('nothing')], [v('sound')])).toThrow('no use for nothing')
    expect(() => carve(model.slice(0, 40), [v('words')], [v('sound')])).toThrow('damaged')
  })
})

const VOWEL_IDS = new Set([24, 25, 31, 39, 41, 51, 63, 69, 72, 76, 83, 86, 87, 102, 135, 138, 156, 157])

/** Speaks every plan as buzzing vowels and hissing consonants, and like the real model a little ahead of it, never quite evenly. */
const mumbler: Speaker = {
  async plan(ids, _style, speed, steps) {
    const durations = Float32Array.from(ids, (id) => (VOWEL_IDS.has(id) ? 3 : 2.4) / speed)
    const n = 2 * (steps ?? ids.map(() => 1)).reduce((a, b) => a + b, 0)
    return { durations, f0: new Float32Array(n).fill(180), energy: new Float32Array(n).fill(5) }
  },
  async speak(ids, _style, steps, f0) {
    const total = steps.reduce((a, b) => a + b, 0)
    const out = new Float32Array(total * 600)
    let at = 0, phase = 0
    ids.forEach((id, i) => {
      const from = at * 600 - Math.round((0.03 + 0.012 * Math.sin(i * 2.4)) * VOICE_RATE)
      at += steps[i]
      const open = VOWEL_IDS.has(id)
      for (let j = Math.max(0, from); j < Math.min(out.length, from + steps[i] * 600 + 600); j++) {
        phase += f0[Math.min(f0.length - 1, Math.floor(j / 300))] / VOICE_RATE
        let v = 0
        if (open) for (let h = 1; h < 9; h++) v += Math.sin(2 * Math.PI * h * phase) / (2 + Math.abs(h - 3))
        out[j] = id === 0 || id === 3 || id === 16 ? 0 : open ? 0.3 * v : 0.004 * Math.sin(j * j)
      }
    })
    return out
  }
}

describe('singing a phrase', () => {
  const at = (text: string, times: [number, number, number][]): ScoreSyllable[] => scoreOf(text.split(' ').map((w) => ({ text: w, syllables: words.say(w).map(() => times.shift()!).map(([midi, from, to]) => [{ midi, from, to }]) })), words)
  const phrase = at('keep the city burning so', [[62, 1, 1.4], [64, 1.4, 1.8], [65, 1.8, 2], [64, 2, 2.6], [62, 2.6, 2.9], [60, 2.9, 3.3], [57, 3.3, 4.6]])
  const voice = { style: new Float32Array(256), shift: 0, vibrato: 25 }

  it('starts every vowel within 20 ms of its note, and holds it there on pitch', async () => {
    const { from, audio } = await singPhrase(mumbler, phrase, voice)
    // Loudness every 2 ms: the vowels are far louder than the hiss between them.
    const loud = Array.from({ length: Math.floor(audio.length / 48) }, (_, i) => Math.hypot(...audio.slice(i * 48, i * 48 + 48)))
    for (const s of phrase) {
      const due = Math.round(((s.notes[0].from - from) * VOICE_RATE) / 48)
      let start = due + 25
      while (start > 0 && loud[start - 1] > 0.12) start--
      expect(Math.abs(start - due) * 2).toBeLessThanOrEqual(20)
    }
    const heard = findNotes(detectPitch(audio, VOICE_RATE))
    for (const s of phrase) {
      const [n] = s.notes
      expect(Math.abs(measureNote(heard, n.from - from + 0.07, n.to - from - 0.09).pitch - n.midi)).toBeLessThan(0.1)
    }
    // The last note lasts, and nothing of the helper words after it is left.
    const end = (loud.length - [...loud].reverse().findIndex((v) => v > 0.12)) * 0.002 + from
    expect(Math.abs(end - 4.6)).toBeLessThan(0.12)
  })

  it('breathes at rests between words, and spells stress and small words the way the model learned them', () => {
    const rested = at('hold on tonight', [[60, 0, 1], [60, 1, 1.5], [62, 2, 2.4], [64, 2.4, 3]])
    expect(breaths(rested).map((b) => b.length)).toEqual([2, 2])
    const ids = spell(at('the love', [[60, 0, 1], [60, 1, 2]])).filter((t) => t.syllable >= 0).map((t) => t.id)
    expect(ids).toEqual([81, 83, 16, 54, 156, 138, 64])
  })

  it('slides like a person, or steps like a robot', () => {
    const two = at('la la', [[60, 0, 1], [67, 1, 2]])
    const person = melodyOf(two, voice).sung, robot = melodyOf(two, { ...voice, robot: true }).sung
    expect(person(0.98)).toBeGreaterThan(60.5)
    expect(person(0.98)).toBeLessThan(66.5)
    expect([robot(0.98), robot(1.02), robot(1.7)]).toEqual([60, 67, 67])
  })

  it('moves a song by whole octaves into the range of the voice', () => {
    const line = (midi: number) => [[{ text: 'la', syllables: [[{ midi, from: 0, to: 1 }]] }]]
    expect([octaveFor(line(64), 'aria'), octaveFor(line(64), 'leo'), octaveFor(line(48), 'aria')]).toEqual([0, -12, 12])
  })
})
