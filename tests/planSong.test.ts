import { describe, expect, it, vi } from 'vitest'
import type { AiContext } from '../src/shared/claude'

const fake = vi.hoisted(() => ({ reply: {} as unknown, asked: [] as string[] }))
vi.mock('../src/shared/claude', async (real) => ({
  ...(await real<object>()),
  callJson: async (_ai: AiContext, req: { messages: { content: unknown }[] }) => {
    const c = req.messages.at(-1)!.content
    fake.asked.push(typeof c === 'string' ? c : (c as { text: string }[]).map((b) => b.text).join('\n'))
    const data = typeof fake.reply === 'function' ? fake.reply(fake.asked.at(-1)) : fake.reply
    return data ? { ok: true, data } : { ok: false, error: 'No answer' }
  }
}))

import { emptyProject, layout, normalizeProject } from '../src/shared/project'
import { applyIdea, planSong, seedLyrics } from '../src/shared/planSong'
import { checkLyrics, writeLyrics } from '../src/shared/lyrics'
import { lyricsBySlot } from '../src/shared/lyricTiming'
import { normalizeIdea, type SongIdea } from '../src/shared/planner'
import { composeSong } from '../src/shared/songwriter'

const ai = { onProgress: () => {} } as unknown as AiContext
const notes = [
  { id: 'aaa', text: 'Night bus\nThe driver knew my name. Your jacket still hangs by the door.' },
  { id: 'bbb', text: 'dad left the kitchen radio on all week, so I just sang over it, louder each night, till the neighbours knew every word' }
]
const reply = {
  message: 'Two rooms, one absence.', theme: 'A house that still sounds lived in', pointOfView: 'I, to my dad', mood: 'warm, tired',
  titles: [{ text: 'Kitchen Radio', note: 'n2' }, { text: 'kitchen radio', note: '' }, { text: 'Louder Each Night', note: 'n1' }, { text: 'Static', note: '' }],
  hooks: [{ text: 'I just sang over it', note: 'n2' }, { text: 'I sang right over it', note: 'n2' }],
  sections: [
    { name: 'Intro', bars: 4, says: '', lines: [] },
    { name: 'Verse', bars: 8, says: 'The jacket by the door', lines: ['your jacket still hangs by the door', 'the coat is gone forever'] },
    { name: 'Chorus', bars: 80, says: 'Singing over the silence', lines: [] },
    { name: 'Verse', bars: 8, says: 'The driver on the way home', lines: ['The driver knew my name'] },
    { name: 'Chorus', bars: 8, says: 'Again', lines: [] }, { nonsense: true }
  ],
  sources: [{ note: 'n1', quote: 'the driver knew my name', use: 'verse 2' }, { note: 'n1', quote: 'the driver forgot me', use: 'bridge' }],
  questions: ['Which song was on?', 'When was this?', 'Why?']
}
const ask = (over: object = {}) => planSong(ai, { notes, wish: '', answers: [], lyrics: '', music: '', ...over })

describe('planSong', () => {
  it('checks every quote against the notes', async () => {
    fake.reply = reply
    const res = await ask()
    if (!res.ok) throw new Error(res.error)
    const { plan } = res
    // The words are theirs only where they really stand in a note, whichever note the model named.
    expect(plan.titles).toEqual([{ text: 'Kitchen Radio', note: 'bbb' }, { text: 'Louder Each Night', note: 'bbb' }, { text: 'Static' }])
    expect(plan.hooks).toEqual([{ text: 'I just sang over it', note: 'bbb' }, { text: 'I sang right over it' }])
    expect(plan.sources).toEqual([{ text: 'The driver knew my name', note: 'aaa', use: 'verse 2' }])
    expect(plan.questions).toHaveLength(2)
    expect(plan.sections.map((s) => [s.name, s.bars, s.lines])).toEqual([
      ['Intro', 4, []], ['Verse', 8, ['Your jacket still hangs by the door']], ['Chorus', 16, []], ['Verse 2', 8, ['The driver knew my name']], ['Chorus', 8, []]
    ])
  })
  it('asks to be asked when the notes are thin, and passes answers on', async () => {
    fake.reply = reply
    await ask({ notes: [{ id: 'x', text: 'sad song about home' }] })
    expect(fake.asked.at(-1)).toContain('ask me what you need to know')
    await ask({ notes: [{ id: 'x', text: 'sad song about home' }], answers: [{ question: 'Which room?', answer: 'The kitchen' }] })
    expect(fake.asked.at(-1)).toContain('The kitchen')
    expect(fake.asked.at(-1)).not.toContain('ask me what you need')
  })
  it('needs something to go on, and survives rubbish', async () => {
    expect((await ask({ notes: [{ id: 'x', text: ' ' }] })).ok).toBe(false)
    fake.reply = { titles: 5, hooks: [null, { text: 4 }], sections: 'no', sources: [3], questions: {} }
    expect((await ask()).ok).toBe(false)
  })
})

const idea: SongIdea = {
  theme: 'Home', title: 'Kitchen Radio', hook: 'I just sang over it', hookMine: true, notes: ['bbb'],
  sections: [
    { name: 'Intro', bars: 4, says: '', lines: [] }, { name: 'Verse 1', bars: 8, says: 'a', lines: ['Your jacket still hangs by the door'] },
    { name: 'Chorus', bars: 8, says: 'b', lines: [] }, { name: 'Verse 2', bars: 8, says: 'c', lines: [] }, { name: 'Chorus', bars: 8, says: 'b', lines: [] }
  ]
}

describe('using a plan', () => {
  it('lays out a blank song and starts its lyric sheet with the words that are theirs', () => {
    const p = normalizeProject(JSON.parse(JSON.stringify(applyIdea(emptyProject(), idea))))
    expect(p.idea).toEqual(idea)
    expect(p.title).toBe('Kitchen Radio')
    expect(layout(p).map((l) => l.section.name)).toEqual(['Intro', 'Verse 1', 'Chorus', 'Verse 2', 'Chorus'])
    expect(p.sections).toHaveLength(4)
    expect(p.lyrics).toBe('[Verse 1]\nYour jacket still hangs by the door\n\n[Chorus]\nI just sang over it\n\n[Verse 2]\n\n[Chorus]')
    // Both choruses sing the hook.
    const words = lyricsBySlot(p)
    expect(p.slots.map((s) => words.get(s.id)?.[0])).toEqual([undefined, 'Your jacket still hangs by the door', 'I just sang over it', undefined, 'I just sang over it'])
  })
  it('follows a changed plan until somebody writes on the lyric sheet', () => {
    const p = applyIdea(emptyProject(), idea)
    const other = { ...idea, sections: idea.sections!.slice(0, 3) }
    expect(applyIdea(p, other).lyrics).toBe(seedLyrics(other))
    expect(applyIdea({ ...p, lyrics: `${p.lyrics}\nmore` }, other).lyrics).toBe(`${p.lyrics}\nmore`)
  })
  it('never passes off a suggested hook as their words', () => {
    expect(seedLyrics({ ...idea, hookMine: undefined })).not.toContain('sang')
  })
  it('leaves music and words that exist alone', () => {
    const p = normalizeProject({
      ...emptyProject(), lyrics: 'mine', parts: [{ id: 'b', name: 'Bass', instrument: 'bass' }],
      sections: [{ id: 's', name: 'Loop', bars: 2, notes: { b: [{ pitch: 'C2', start: 0, length: 2, velocity: 1 }] } }], slots: [{ id: 'x', section: 's' }]
    })
    const next = applyIdea(p, idea)
    expect(next.sections).toBe(p.sections)
    expect(next.lyrics).toBe('mine')
  })
  it('reads old and broken ideas', () => {
    expect(normalizeIdea({ theme: 'rain' })).toEqual({ theme: 'rain' })
    expect(normalizeIdea({ theme: '', sections: [null, { name: '' }] })).toBeUndefined()
    expect(normalizeIdea({ theme: 3, title: 'A', sections: [{ name: 'V', bars: -4, lines: ['x', 2] }], notes: ['a', 'a', 1] }))
      .toEqual({ theme: '', title: 'A', sections: [{ name: 'V', bars: 1, says: '', lines: ['x'] }], notes: ['a'] })
  })
})

describe('writing with a plan', () => {
  it('marks a line as theirs when it stands in their notes', () => {
    const r = checkLyrics([{ label: 'V', lines: [{ text: 'the driver knew my name', mine: false }, { text: 'the driver knew', mine: true }, { text: 'he knew my name', mine: true }] }], '', notes)
    expect(r.sections[0].lines).toEqual([{ text: 'The driver knew my name', mine: true }, { text: 'The driver knew', mine: true }, { text: 'he knew my name', mine: false }])
  })
  it('gives the lyric writer the plan and the notes', async () => {
    fake.reply = { message: 'ok', sections: [{ label: 'Verse 1', lines: [{ text: 'x', mine: false }] }] }
    await writeLyrics(ai, { lyrics: '', instruction: 'go', keepMine: true, song: { title: 'a', bpm: 100, key: 'C', tracks: [] }, idea, notes })
    expect(fake.asked.at(-1)).toContain('I just sang over it')
    expect(fake.asked.at(-1)).toContain('dad left the kitchen radio on')
  })
  it('gives the composer the plan, the notes and a free hand with the tempo, and keeps the title', async () => {
    fake.asked = []
    fake.reply = (text: string) => (text.includes('Request:')
      ? { message: 'Done', title: 'Something Else', bpm: 72, key: 'D major', swing: 0, instruments: [{ name: 'Bass', instrument: 'bass', volume: 0.7 }], sections: idea.sections!.map((s) => ({ name: s.name, bars: s.bars, write: true, brief: '' })), order: idea.sections!.map((s) => s.name) }
      : { parts: [{ instrument: 'Bass', notes: [{ pitch: 'D2', start: 0, length: 4, velocity: 1 }] }] })
    const res = await composeSong(ai, { prompt: 'write it', project: applyIdea(emptyProject(), idea), history: [], notes })
    if (!res.ok) throw new Error(res.error)
    expect(fake.asked[0]).toMatch(/kitchen radio on[\s\S]*Nothing is composed yet/)
    expect(fake.asked[1]).toContain('What the musician wants the song to be')
    expect(res.project).toMatchObject({ title: 'Kitchen Radio', bpm: 72 })
    expect(layout(res.project).map((l) => l.section.name)).toEqual(['Intro', 'Verse 1', 'Chorus', 'Verse 2', 'Chorus'])
  })
})
