import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { carve, type Value } from '@shared/onnxCarve'
import { emptyProject, type Project } from '@shared/project'
import { singPlan } from '@shared/singPlan'
import { guideLines, scoreOf } from '@shared/vocals/guide'
import { Pronouncer, pack } from '@shared/vocals/pronounce'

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
