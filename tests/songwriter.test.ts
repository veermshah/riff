import { describe, expect, it, vi } from 'vitest'
import type { AiContext } from '../src/shared/claude'

const answers = vi.hoisted(() => ({ reply: (_req: { system: string; schema: Record<string, unknown>; text: string }): unknown => ({}) }))
vi.mock('../src/shared/claude', async (real) => ({
  ...(await real<object>()),
  callJson: async (_ai: AiContext, req: { system: string; schema: Record<string, unknown>; messages: { content: unknown }[] }) => {
    const last = req.messages.at(-1)!.content
    const text = typeof last === 'string' ? last : (last as { text: string }[]).map((b) => b.text).join('\n')
    const data = answers.reply({ system: req.system, schema: req.schema, text })
    return data ? { ok: true, data } : { ok: false, error: 'No answer' }
  }
}))

import { emptyProject, layout, newLane, normalizeProject, type Project } from '../src/shared/project'
import { composeSong, normalizePlan } from '../src/shared/songwriter'

const ai = { onProgress: () => {} } as unknown as AiContext
const note = (pitch: string, start: number) => ({ pitch, start, length: 2, velocity: 0.8 })

const plan = (extra: object = {}) => ({
  message: 'Here it is.', title: 'New Song', bpm: 100, key: 'C minor', swing: 0,
  instruments: [{ name: 'Drums', instrument: 'drums', volume: 0.8 }, { name: 'Bass', instrument: 'bass', volume: 0.7 }],
  sections: [{ name: 'Verse', bars: 4, write: true, brief: 'a' }, { name: 'Chorus', bars: 8, write: true, brief: 'b' }],
  order: ['Verse', 'Chorus', 'Verse', 'Chorus'], ...extra
})
const isPlan = (schema: Record<string, unknown>) => 'order' in (schema.properties as object)
const names = (p: Project) => layout(p).map((l) => l.section.name)

describe('normalizePlan', () => {
  it('drops duplicates, unknown sections in the order, and absurd sizes', () => {
    const p = normalizePlan(plan({
      sections: [{ name: 'Verse', bars: 900, write: true, brief: '' }, { name: 'verse', bars: 4, write: true, brief: '' }, { bars: 2 }],
      order: ['Verse', 'Nowhere', 'VERSE', 5]
    }), emptyProject())
    expect(p.sections).toHaveLength(1)
    expect(p.sections[0].bars).toBeLessThanOrEqual(32)
    expect(p.order).toEqual(['Verse', 'Verse'])
  })
  it('writes a section it was told to keep when there is nothing to keep', () => {
    expect(normalizePlan(plan({ sections: [{ name: 'Bridge', bars: 4, write: false, brief: '' }] }), emptyProject()).sections[0].write).toBe(true)
  })
})

describe('composeSong', () => {
  it('writes every section once and plays them in order', async () => {
    const written: string[] = []
    answers.reply = ({ schema, text }) => {
      if (isPlan(schema)) return plan()
      written.push(/Write "(\w+)"/.exec(text)![1])
      return { parts: [{ instrument: 'Bass', notes: [note('C2', 0), note('C2', 999)] }, { instrument: 'Drums', notes: [note('kick', 0)] }] }
    }
    const res = await composeSong(ai, { prompt: 'a song', project: emptyProject(), history: [] })
    if (!res.ok) throw new Error(res.error)
    expect(names(res.project)).toEqual(['Verse', 'Chorus', 'Verse', 'Chorus'])
    expect(written.sort()).toEqual(['Chorus', 'Verse'])
    const bass = res.project.parts.find((x) => x.name === 'Bass')!
    // The note past the end of the section is gone.
    for (const s of res.project.sections) expect(s.notes[bass.id]).toHaveLength(1)
  })

  const mine = () => normalizeProject({
    ...emptyProject(), bpm: 87, key: 'A minor',
    sections: [{ id: 's1', name: 'Verse', bars: 4, notes: { g: [note('A3', 0)], b: [note('A2', 0)] } }],
    slots: [{ id: 'x', section: 's1' }],
    parts: [{ id: 'g', name: 'Guitar', instrument: 'pluck', volume: 0.8, muted: false, locked: true }, { id: 'b', name: 'Bass', instrument: 'bass', volume: 0.8, muted: false, locked: false }]
  })

  it('keeps what the musician played, with its tempo and key', async () => {
    answers.reply = ({ schema }) => (isPlan(schema) ? plan() : { parts: [{ instrument: 'Bass', notes: [note('C2', 4)] }, { instrument: 'Guitar', notes: [note('C5', 0)] }] })
    const res = await composeSong(ai, { prompt: 'make it a song', project: mine(), history: [] })
    if (!res.ok) throw new Error(res.error)
    expect(res.project).toMatchObject({ bpm: 87, key: 'A minor' })
    expect(res.project.sections.find((s) => s.name === 'Verse')!.notes.g).toEqual([note('A3', 0)])
    expect(res.project.parts.find((x) => x.id === 'g')).toMatchObject({ name: 'Guitar', locked: true })
  })

  it('leaves sections alone that the plan keeps', async () => {
    answers.reply = ({ schema }) => (isPlan(schema)
      ? plan({ instruments: [{ name: 'Bass', instrument: 'bass', volume: 0.7 }], sections: [{ name: 'Verse', bars: 4, write: false, brief: '' }, { name: 'Bridge', bars: 2, write: true, brief: '' }], order: ['Verse', 'Bridge'] })
      : { parts: [{ instrument: 'Bass', notes: [note('E2', 0)] }] })
    const before = mine()
    const res = await composeSong(ai, { prompt: 'add a bridge', project: before, history: [] })
    if (!res.ok) throw new Error(res.error)
    expect(res.project.sections.find((s) => s.name === 'Verse')!.notes).toEqual(before.sections[0].notes)
    // Its place on the timeline survives too, so recorded vocals stay with it.
    expect(res.project.slots[0].id).toBe('x')
  })

  it('writes a guide melody without touching any other part', async () => {
    answers.reply = () => ({ parts: [{ instrument: 'Vocal', notes: [note('A4', 0)] }, { instrument: 'Bass', notes: [note('C1', 0)] }] })
    const before = { ...mine(), lyrics: '[Verse]\nla la' }
    const res = await composeSong(ai, { prompt: 'melody', project: before, history: [], task: 'melody' })
    if (!res.ok) throw new Error(res.error)
    expect(res.project.sections[0].notes.b).toEqual(before.sections[0].notes.b)
    const vocal = res.project.parts.find((x) => x.name === 'Vocal')!
    expect(res.project.sections[0].notes[vocal.id]).toHaveLength(1)
    expect(res.project.parts.find((x) => x.id === 'b')!.locked).toBe(false)
  })

  it('keeps the rest when one section fails, and says so', async () => {
    answers.reply = ({ schema, text }) => (isPlan(schema) ? plan() : text.includes('Write "Verse"') ? null : { parts: [{ instrument: 'Bass', notes: [note('C2', 0)] }] })
    const res = await composeSong(ai, { prompt: 'a song', project: emptyProject(), history: [] })
    if (!res.ok) throw new Error(res.error)
    expect(res.message).toContain('"Verse"')
  })

  it('leaves a section as it was when its rewrite fails', async () => {
    const old = (pitch: string) => ({ bass: [note(pitch, 0)] })
    const p = normalizeProject({
      sections: [{ id: 'v', name: 'Verse', bars: 4, notes: old('E2') }, { id: 'c', name: 'Chorus', bars: 8, notes: old('F2') }],
      parts: [{ id: 'bass', name: 'Bass', instrument: 'bass' }]
    })
    answers.reply = ({ schema, text }) => (isPlan(schema) ? plan() : text.includes('Write "Verse"') ? null : { parts: [{ instrument: 'Bass', notes: [note('C2', 0)] }] })
    const res = await composeSong(ai, { prompt: 'make it better', project: p, history: [] })
    if (!res.ok) throw new Error(res.error)
    expect(res.project.sections.map((s) => s.notes.bass.map((n) => n.pitch))).toEqual([['E2'], ['C2']])
  })

  it('does not change the tempo under recorded vocals', async () => {
    answers.reply = ({ schema }) => (isPlan(schema) ? plan() : { parts: [{ instrument: 'Bass', notes: [note('C2', 0)] }] })
    const lane = { ...newLane('Vocal', 'vocal'), clips: [{ id: 'c', take: 't', start: 0, offset: 0, length: 2 }], takes: [{ id: 't', name: 'Take 1', kind: 'recorded', start: 0, duration: 2 }] }
    const p = normalizeProject({ ...mine(), parts: [], lanes: [lane] })
    const res = await composeSong(ai, { prompt: 'a song', project: p, history: [] })
    if (!res.ok) throw new Error(res.error)
    expect(res.project.bpm).toBe(87)
  })
})
