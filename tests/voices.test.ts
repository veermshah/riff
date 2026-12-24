import { describe, expect, it } from 'vitest'
import { addSection, cloneProject, emptyProject, hearTake, moveSlot, newLane, newSection, normalizeProject, stepSeconds, type Project, type Take } from '@shared/project'
import { DEFAULT_TUNE } from '@shared/song'
import { parseKey } from '@shared/theory'
import { addVoice, canLead, removeVoice, syncVoices, voicesOf } from '@shared/voiceLanes'
import { detectPitch } from '@shared/vocals/pitch'
import { findNotes, measureNote } from '@shared/vocals/notes'
import { judge, recipeFor } from '@shared/vocals/recipe'
import { analyse, type TuneContext } from '@shared/vocals/tune'
import { alongScale, makeVoice } from '@shared/vocals/voices'
import { WOMAN, sing } from './helpers/voice'

const take = (id: string, more: Partial<Take> = {}): Take => ({ id, name: id, kind: 'recorded', start: 0, duration: 6, tune: DEFAULT_TUNE, ...more })

function song(...takes: Take[]): Project {
  let p = emptyProject()
  p = { ...p, key: 'C major', parts: [{ id: 'v', name: 'Vocal', instrument: 'keys', volume: 0.8, muted: false, locked: false }], sections: [{ ...p.sections[0], notes: { v: [{ pitch: 'C4', start: 0, length: 16, velocity: 0.8 }] } }] }
  let lane = { ...newLane('Lead', 'vocal'), id: 'lead', takes }
  for (const t of takes) lane = hearTake(lane, t.id, 0, 999, stepSeconds(p.bpm))
  return { ...p, lanes: [lane] }
}
const withTake = (p: Project, id: string, patch: Partial<Take>): Project => ({ ...p, lanes: p.lanes.map((l) => ({ ...l, takes: l.takes.map((t) => (t.id === id ? { ...t, ...patch } : t)) })) })
const recipe = (p: Project, id = 'a') => recipeFor(p, p.lanes.flatMap((l) => l.takes).find((t) => t.id === id)!)

describe('what a take is made with', () => {
  const p = song(take('a'))
  const made = recipe(p)!

  it('changes with everything that changes the sound, and comes back with undo', () => {
    for (const other of [
      withTake(p, 'a', { tune: { ...DEFAULT_TUNE, strength: 0.5 } }),
      withTake(p, 'a', { tune: { ...DEFAULT_TUNE, formant: 2 } }),
      withTake(p, 'a', { tune: { ...DEFAULT_TUNE, on: false } }),
      withTake(p, 'a', { edits: { notes: [{ at: 1, pitch: 62 }] } }),
      { ...p, key: 'D major' },
      { ...p, bpm: p.bpm + 10 },
      { ...p, sections: [{ ...p.sections[0], notes: {} }] }
    ]) {
      expect(recipe(other)).not.toBe(made)
      expect(judge(recipe(other), made, true)).toBe('make')
    }
    expect(recipe(withTake(withTake(p, 'a', { tune: { ...DEFAULT_TUNE, speed: 0 } }), 'a', { tune: { ...DEFAULT_TUNE } }))).toBe(made)
  })

  it('stays the same for what does not', () => {
    expect(recipe({ ...p, title: 'x', lyrics: 'la', lanes: p.lanes.map((l) => ({ ...l, volume: 0.1, muted: true })) })).toBe(made)
    expect(recipe(withTake(p, 'a', { name: 'Best one' }))).toBe(made)
    // Moving the section moves the take and its melody together.
    const moved = moveSlot(addSection(p, newSection('Intro', 4)), addSection(p, newSection('Intro', 4)).slots[1].id, 0)
    expect(recipe({ ...moved })).toBe(made)
    // Without the melody, notes written elsewhere don't matter.
    const free = withTake(p, 'a', { tune: { ...DEFAULT_TUNE, followMelody: false } })
    expect(recipe({ ...free, sections: [{ ...free.sections[0], notes: {} }] })).toBe(recipe(free))
  })

  it('drops a result that comes too late', () => {
    // Strength moved, then autotune switched off while the first job runs.
    const first = recipe(withTake(p, 'a', { tune: { ...DEFAULT_TUNE, strength: 0.5 } }))
    const off = recipe(withTake(p, 'a', { tune: { ...DEFAULT_TUNE, strength: 0.5, on: false } }))
    expect(first).not.toBe(off)
    expect(judge(off, off!, true)).toBe('fits')
    expect(judge(off, first!, true)).toBe('make')
  })

  it('leaves the sound of songs from older versions alone until something changes', () => {
    expect(judge(made, undefined, true)).toBe('adopt')
    expect(judge(made, undefined, false)).toBe('make')
    expect(recipe(song(take('a', { kind: 'generated' })))).toBeNull()
    expect(judge(null, undefined, true)).toBe('fits')
  })
})

describe('doubles and harmonies', () => {
  it('follow the lead through takes, moves and undo', () => {
    const p = addVoice(addVoice(song(take('a')), 'lead', 'third-up'), 'lead', 'double-left')
    const [lead, third, left] = p.lanes
    expect(voicesOf(p, 'lead')).toEqual([third, left])
    expect(third).toMatchObject({ name: 'Third above', kind: 'vocal', takes: [{ kind: 'derived', from: { take: 'a', part: 'third-up' } }] })
    expect(third.clips).toHaveLength(1)
    expect(left.mix?.pan).toBeLessThan(0)
    expect(canLead(lead)).toBe(true)
    expect(canLead(third)).toBe(false)
    expect(syncVoices(p)).toBe(p)
    // Another take is chosen for half of it.
    const both = syncVoices({ ...p, lanes: [hearTake({ ...lead, takes: [...lead.takes, take('b')] }, 'b', 0, 8, stepSeconds(p.bpm)), third, left] })
    expect(both.lanes[1].takes.map((t) => t.from?.take)).toEqual(['a', 'b'])
    expect(both.lanes[1].clips.map((c) => c.start)).toEqual(both.lanes[0].clips.map((c) => c.start))
    // The lead's settings are part of what a voice is made with.
    const id = third.takes[0].id
    expect(recipe(withTake(p, 'a', { edits: { notes: [{ at: 1, pitch: 62 }] } }), id)).not.toBe(recipe(p, id))
    expect(addVoice(p, 'lead', 'third-up')).toBe(p)
    expect(removeVoice(p, 'lead', 'third-up').lanes).toHaveLength(2)
  })

  it('survive saving, loading and copying', () => {
    const p = addVoice(song(take('a')), 'lead', 'fifth-down')
    const back = normalizeProject(JSON.parse(JSON.stringify(p)))
    expect(back.lanes[1].follows).toEqual({ lane: 'lead', part: 'fifth-down' })
    expect(syncVoices(back)).toBe(back)
    const { project } = cloneProject(p)
    expect(project.lanes[1].takes[0].from!.take).toBe(project.lanes[0].takes[0].id)
    expect(syncVoices(project)).toBe(project)
    expect(normalizeProject({ ...p, lanes: [{ ...p.lanes[1], takes: [{ id: 'x', kind: 'derived' }], follows: { lane: 3 } }] }).lanes[0].follows).toBeUndefined()
  })

  it('count steps of the scale, not semitones', () => {
    const c = parseKey('C major')
    expect([60, 62, 64, 71].map((m) => alongScale(m, 2, c))).toEqual([64, 65, 67, 74])
    expect([60, 62, 64].map((m) => alongScale(m, -2, c))).toEqual([57, 59, 60])
    expect(alongScale(65, 7, c)).toBe(77)
  })

  it('sing the chord notes in tune, a moment later, as long as the lead', () => {
    const s = sing([{ midi: 60, dur: 0.6, cents: 30 }, { midi: 64, dur: 0.7, cents: -25 }, { midi: 62, dur: 0.7, onset: 's' }], { sampleRate: 48000, ...WOMAN })
    const ctx: TuneContext = { sampleRate: 48000, key: 'C major', guide: [], early: 0.1 }
    const known = analyse(s.x, 48000)
    for (const [part, want] of [['third-up', [64, 67, 65]], ['double-right', [60, 64, 62]]] as const) {
      const out = makeVoice(s.x, ctx, DEFAULT_TUNE, undefined, part, 'a', known)
      expect(out.length).toBe(s.x.length)
      const now = findNotes(detectPitch(out, 48000))
      known.singing.notes.forEach((n, i) => expect(Math.abs(measureNote(now, n.from + 0.02, n.to).pitch - want[i])).toBeLessThan(0.15))
      // The same every time, so nothing changes behind the singer's back.
      expect(makeVoice(s.x, ctx, DEFAULT_TUNE, undefined, part, 'a', known)).toEqual(out)
    }
  })
})
