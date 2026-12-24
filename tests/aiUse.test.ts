import { describe, expect, it } from 'vitest'
import { aiUse, creditAi, normalizeSource, type AiSource } from '../src/shared/backing'
import { adoptRewrite, emptyProject, newLane, normalizeProject, type Project, type Take } from '../src/shared/project'
import { DEFAULT_TUNE } from '../src/shared/song'

const take = (over: Partial<Take>): Take => ({ id: 'v1', name: 'Version 1', kind: 'imported', start: 0, duration: 10, tune: DEFAULT_TUNE, ...over })
const withLane = (p: Project, t: Take, kind: 'music' | 'vocal' = 'music', muted = false): Project =>
  ({ ...p, lanes: [...p.lanes, { ...newLane('x', kind), muted, takes: [t], clips: [{ id: 'c', take: t.id, start: 0, offset: 0, length: 10 }] }] })
const withNotes = (p: Project): Project => ({
  ...p, parts: [{ id: 't1', name: 'Bass', instrument: 'bass', volume: 0.8, muted: false } as Project['parts'][number]],
  sections: p.sections.map((s) => ({ ...s, notes: { t1: [{ pitch: 'C2', start: 0, length: 4, velocity: 0.8 }] } }))
})
const source: AiSource = { engine: 'ACE-Step 1.5', prompt: 'warm soul', model: 'acestep-v15-turbo', task: 'follow', date: '2026-12-24' }

describe('aiUse', () => {
  it('finds nothing in a song made by hand', () => {
    const p = withLane({ ...withNotes(emptyProject()), lyrics: 'my own words' }, take({ kind: 'recorded' }), 'vocal')
    expect(aiUse(p)).toEqual({ music: false, vocals: false, lyrics: false, tools: [], text: 'No AI-made parts that Riff knows of.' })
  })

  it('credits the model behind a guide voice, and keeps it when the song is saved', () => {
    const p = withLane(emptyProject(), take({ kind: 'generated', singer: 'kokoro' }), 'vocal')
    expect(aiUse(normalizeProject(JSON.parse(JSON.stringify(p))))).toMatchObject({ vocals: true, tools: ['Kokoro'], text: 'AI made a computer voice (Kokoro).' })
  })

  it('names what an AI made', () => {
    let p = creditAi(creditAi({ ...withNotes(emptyProject()), lyrics: 'la la' }, 'notes'), 'lyrics')
    p = withLane(withLane(p, take({ source })), take({ id: 'v2', kind: 'generated' }), 'vocal')
    const use = aiUse(p)
    expect(use).toMatchObject({ music: true, vocals: true, lyrics: true, tools: ['ACE-Step 1.5', 'Claude', "Riff's computer voice"] })
    expect(use.text).toBe("AI made the backing music (ACE-Step 1.5), notes for the instruments (Claude), some or all of the lyrics (Claude) and a computer voice (Riff's own).")
  })

  it('only counts audio that is in the song', () => {
    expect(aiUse(withLane(emptyProject(), take({ source }), 'music', true)).music).toBe(false)
    const unused = withLane(emptyProject(), take({ source }))
    expect(aiUse({ ...unused, lanes: unused.lanes.map((l) => ({ ...l, clips: [] })) }).music).toBe(false)
    expect(aiUse(creditAi(emptyProject(), 'lyrics')).lyrics).toBe(false)
  })

  it('admits what it does not know about older songs', () => {
    const { ai: _ai, ...old } = { ...withNotes(emptyProject()), lyrics: 'words' }
    const p = normalizeProject(JSON.parse(JSON.stringify(old)))
    expect(p.ai).toBeUndefined()
    expect(aiUse(p)).toMatchObject({ music: false, lyrics: 'unknown', text: 'Riff has no record of whether AI helped with the notes and the lyrics.' })
    expect(aiUse(creditAi(p, 'notes'))).toMatchObject({ music: true, lyrics: 'unknown' })
  })

  it('remembers a rewrite, whatever else changed meanwhile', () => {
    const given = withNotes(emptyProject())
    const now = creditAi({ ...given, lyrics: 'la' }, 'lyrics')
    expect(adoptRewrite(now, creditAi(given, 'notes'), given).ai).toEqual({ notes: true, lyrics: true })
    expect(adoptRewrite(now, given, given).ai).toEqual({ notes: false, lyrics: true })
  })

  it('survives saving, and junk', () => {
    const p = withLane(creditAi(emptyProject(), 'notes'), take({ source: { ...source, host: 'Hugging Face', bpm: 96, part: 'drums', timing: 'drifts' } }))
    const back = normalizeProject(JSON.parse(JSON.stringify(p)))
    expect(back.ai).toEqual(p.ai)
    expect(back.lanes[0].takes[0].source).toEqual(p.lanes[0].takes[0].source)
    expect(normalizeSource({ engine: 'x', prompt: 4, model: {}, task: 'hack', date: 'yesterday', timing: 1 })).toEqual({ engine: 'x', prompt: '' })
    expect(normalizeSource({ engine: '  ' })).toBeUndefined()
    expect(normalizeProject({ ...p, ai: 'yes' }).ai).toBeUndefined()
  })
})
