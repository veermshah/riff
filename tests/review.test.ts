import { describe, expect, it, vi } from 'vitest'
import type { AiContext } from '../src/shared/claude'

const fake = vi.hoisted(() => ({ reply: {} as unknown, asked: '' }))
vi.mock('../src/shared/claude', async (real) => ({
  ...(await real<object>()),
  callJson: async (_ai: AiContext, req: { messages: { content: unknown }[] }) => {
    fake.asked = req.messages.at(-1)!.content as string
    return fake.reply ? { ok: true, data: fake.reply } : { ok: false, error: 'No answer' }
  }
}))

import { NO_POLISH } from '../src/shared/dsp/polish'
import { paperFacts, type Facts } from '../src/shared/feedback'
import { applyFix, checkFix, fixLabel, writes, type Fix } from '../src/shared/fixes'
import { layout, normalizeProject, stepSeconds, totalSteps, type Project } from '../src/shared/project'
import { readings } from '../src/shared/readings'
import { normalizeReview, reviewSong } from '../src/shared/review'

const note = (pitch: string, start: number) => ({ pitch, start, length: 4, velocity: 0.8 })
const lyrics = '[Verse 1]\nThe kettle clicks off\nNobody answers the phone\n\n[Chorus]\nLeave it on'
const song = (over: object = {}): Project => normalizeProject({
  id: 'song', title: 'Kitchen Radio', bpm: 120, key: 'A minor', lyrics,
  parts: [{ id: 'bass', name: 'Bass', instrument: 'bass', volume: 0.8 }, { id: 'keys', name: 'Keys', instrument: 'keys', volume: 0.5 }],
  sections: [
    { id: 'i', name: 'Intro', bars: 8, notes: { keys: [note('C4', 0)] } }, { id: 'v', name: 'Verse', bars: 8, notes: { bass: [note('A2', 0)], keys: [note('C4', 100)] } },
    { id: 'c', name: 'Chorus', bars: 8, notes: { bass: [note('F2', 0)] } }
  ],
  slots: ['i', 'v', 'c', 'v', 'c'].map((section, n) => ({ id: `p${n}`, section })),
  lanes: [{
    id: 'lead', name: 'Lead vocal', kind: 'vocal', volume: 0.9,
    takes: [{ id: 't1', name: 'Take 1', kind: 'recorded', start: 128, duration: 20, tune: { on: false } }],
    clips: [{ id: 'k', take: 't1', start: 128, offset: 0, length: 20 }]
  }],
  ...over
})
const p = song()
const level = (x: Project, id: string) => [...x.parts, ...x.lanes].find((y) => y.id === id)!.volume
const dB = (a: number, b: number) => 20 * Math.log10(a / b)

describe('fixes', () => {
  it('refuses what cannot be done to this song', () => {
    const bad: unknown[] = [
      null, {}, { do: 'delete' }, { do: 'none' }, { do: 'voice', db: 0 }, { do: 'voice', db: 'loud' }, { do: 'level', id: 'nobody', db: 2 }, { do: 'tone', id: 'bass', band: 'sub', db: 2 },
      { do: 'sound', lane: 'lead', preset: 'robot' }, { do: 'soften', lane: 'bass' }, { do: 'tune', lane: 'bass', preset: 'pop' }, { do: 'tune', lane: 'lead', preset: 'hard' }, { do: 'nudge', lane: 'lead', ms: 3 }, { do: 'shorten', slot: 'p0', bars: 8 }, { do: 'shorten', slot: 'p0', bars: -3 },
      { do: 'add', kind: 'verse', after: 'p1' }, { do: 'add', kind: 'bridge', after: 'zz' }, { do: 'rework', section: 'p0', how: 'bigger' },
      { do: 'words', lines: [{ from: 'not a line', to: 'x' }, { from: '[Chorus]', to: 'x' }, { from: 'Leave it on', to: '[Chorus]' }, 5] }
    ]
    for (const f of bad) expect(checkFix(f, p), JSON.stringify(f)).toBeNull()
    expect(applyFix(p, bad[5] as Fix)).toBe(p)
    expect(checkFix({ do: 'voice', db: 99 }, p)).toEqual({ do: 'voice', db: 10 })
    expect(checkFix({ do: 'voice', db: 2 }, song({ lanes: [] }))).toBeNull()
  })
  it('turns the voice up against the band even when its fader is nearly at the top', () => {
    const next = applyFix(p, { do: 'voice', db: 4 })
    expect(level(next, 'lead')).toBe(1)
    for (const id of ['bass', 'keys']) expect(dB(level(next, 'lead') / level(p, 'lead'), level(next, id) / level(p, id))).toBeCloseTo(4, 1)
    expect(level(applyFix(p, { do: 'voice', db: -4 }), 'bass')).toBe(0.8)
  })
  it('changes tone and evenness on top of what is there', () => {
    const once = applyFix(p, { do: 'tone', id: 'bass', band: 'low', db: -3 })
    expect(applyFix(once, { do: 'tone', id: 'bass', band: 'low', db: -2 }).parts[0].mix).toEqual({ low: -5 })
    expect(applyFix(p, { do: 'even', lane: 'lead' }).lanes[0].mix).toEqual({ comp: 0.4 })
    expect(applyFix(p, { do: 'soften', lane: 'lead' }).lanes[0].mix).toEqual({ deess: 0.4 })
    expect(checkFix({ do: 'sound', lane: 'lead', preset: 'warm' }, applyFix(p, { do: 'sound', lane: 'lead', preset: 'warm' }))).toBeNull()
  })
  it('tunes the takes that are heard, once', () => {
    const next = applyFix(p, { do: 'tune', lane: 'lead', preset: 'pop' })
    expect(next.lanes[0].takes[0].tune).toMatchObject({ on: true, speed: 0.045 })
    expect(checkFix({ do: 'tune', lane: 'lead', preset: 'pop' }, next)).toBeNull()
    expect(checkFix({ do: 'tune', lane: 'lead', preset: 'tight' }, next)).not.toBeNull()
  })
  it('moves the voice in time, cutting what falls off the front', () => {
    const step = stepSeconds(p.bpm)
    const next = applyFix(p, { do: 'nudge', lane: 'lead', ms: -60 }).lanes[0]
    expect(next.clips[0].start).toBeCloseTo(128 - 0.06 / step)
    expect(next.takes[0].start).toBeCloseTo(next.clips[0].start)
    const at0 = song({ lanes: [{ ...p.lanes[0], takes: [{ ...p.lanes[0].takes[0], start: 0 }], clips: [{ ...p.lanes[0].clips[0], start: 0 }] }] })
    const cut = applyFix(at0, { do: 'nudge', lane: 'lead', ms: -60 }).lanes[0]
    expect(cut.clips[0]).toMatchObject({ start: 0 })
    expect(cut.clips[0].offset).toBeCloseTo(0.06)
    // Using the whole take again puts it in the same place.
    expect(cut.takes[0].places![0]).toMatchObject({ start: 0, offset: cut.clips[0].offset })
  })
  it('shortens one place, and the singing after it moves along', () => {
    const next = applyFix(p, { do: 'shorten', slot: 'p1', bars: 4 })
    expect(layout(next).map((l) => l.section.bars)).toEqual([8, 4, 8, 8, 8])
    const intro = applyFix(p, { do: 'shorten', slot: 'p0', bars: 4 })
    expect(totalSteps(intro)).toBe(totalSteps(p) - 64)
    expect(intro.lanes[0].clips[0].start).toBe(64)
  })
  it('replaces lines and says an AI helped', () => {
    const next = applyFix(p, { do: 'words', lines: [{ from: 'Nobody answers the phone', to: 'The phone rings out on its own' }] }, 'ChatGPT')
    expect(next.ai?.by).toEqual(['ChatGPT'])
    expect(next.lyrics).toBe(lyrics.replace('Nobody answers the phone', 'The phone rings out on its own'))
    expect(next.ai?.lyrics).toBe(true)
  })
  it('asks the composer for what has to be written', () => {
    expect(writes({ do: 'add', kind: 'bridge', after: 'p3' }, p)!.prompt).toMatch(/"Bridge" right after the last "Verse", before the "Chorus"/)
    expect(writes({ do: 'rework', section: 'c', how: 'bigger' }, p)).toMatchObject({ section: 'c' })
    expect(writes({ do: 'voice', db: 2 }, p)).toBeNull()
    expect(fixLabel({ do: 'nudge', lane: 'lead', ms: -60 }, p)).toBe('Move the vocal 60 ms earlier')
    expect(fixLabel({ do: 'tone', id: 'bass', band: 'low', db: -3 }, p)).toBe('Take off 3 dB of low end from Bass')
  })
})

const facts: Facts = {
  ...paperFacts(p), voice: -7.2,
  singing: [{ lane: 'lead', name: 'Lead vocal', sung: 18, pitch: { off: 21, lean: -14, inTune: 0.6, raw: 21, spots: [{ from: 160, to: 176, cents: -41, line: 'Leave it on' }] }, timing: { against: 'melody', lean: 62, spread: 12, spots: [] } }],
  sections: layout(p).map((l) => ({ slot: l.slot.id, section: l.section.id, name: l.section.name, from: l.from, to: l.to, loudness: l.section.id === 'c' ? -15 : -14.8 })),
  mix: {
    monoLoss: 0.4,
    report: {
      before: { integrated: -19, shortTermMax: -16, range: 5, truePeak: 0.4 }, after: { integrated: -14, shortTermMax: -12, range: 4, truePeak: -1.2 },
      polish: NO_POLISH, limited: 3, strain: 2, glued: 0, held: 0, short: false, balance: { low: 6, mid: -8, high: -20 }
    }
  }
}

describe('readings', () => {
  it('says what was measured, where, and offers only fixes that work here', () => {
    const all = readings(facts, p)
    const find = (re: RegExp) => all.find((r) => re.test(r.text))!
    expect(find(/41 cents flat at 0:20, bar 11/)).toMatchObject({ at: 160, fix: { do: 'tune', preset: 'natural' } })
    expect(find(/62 ms behind the written melody/).fix).toEqual({ do: 'nudge', lane: 'lead', ms: -62 })
    expect(find(/7\.2 dB quieter than the band/).fix).toEqual({ do: 'voice', db: 8 })
    expect(find(/low end is 6 dB stronger/).fix).toMatchObject({ do: 'tone', id: 'bass', band: 'low' })
    expect(find(/no louder than the verse/).fix).toEqual({ do: 'rework', section: 'c', how: 'bigger' })
    for (const r of all) if (r.fix) expect(checkFix(r.fix, p)).toEqual(r.fix)
  })
  it('works on nothing at all', () => {
    const blank = normalizeProject({})
    expect(readings(paperFacts(blank), blank)).toHaveLength(1)
  })
})

describe('reviewSong', () => {
  const point = (over: object = {}) => ({ title: 'T', text: 'Because.', where: '', bar: 0, fix: { action: 'none', target: '', option: '', amount: 0, lines: [] }, ...over })
  const act = (action: string, target = '', option = '', amount = 0, lines: unknown[] = []) => ({ fix: { action, target, option, amount, lines } })

  it('gives the model the measurements, the structure and the words', async () => {
    fake.reply = { message: 'Close.', works: ['The kettle line'], points: [point()] }
    const res = await reviewSong({} as AiContext, { project: p, facts })
    expect(res.ok).toBe(true)
    for (const s of ['S3 "Chorus": 0:32, bars 17 to 24', 'S4 "Verse": 0:48, bars 25 to 32, the same music as S2', 'T3 "Lead vocal": vocal, sung by them, volume 90%, tuning off', 'Nobody answers the phone', '-41 cents']) expect(fake.asked).toContain(s)
  })
  it('turns its fixes into ours and drops the ones that point nowhere', () => {
    const r = normalizeReview({
      message: 'Good bones. I would give it 7 out of 10. Start with the voice.', works: ['a', 5, 'b', 'c', 'd', 'e'],
      points: [
        point({ where: 'S3', ...act('voice', '', '', 5) }), point({ where: 's2', bar: 12, ...act('tune', 'T3', 'Pop') }), point({ bar: 900, ...act('level', 'T9', '', 3) }),
        point(act('add', 'S4', 'bridge')), point(act('words', '', '', 0, [{ from: 'Leave it on', to: 'Leave it on for him' }])), {}, point(act('shorten', 'S1', '', 4)), point()
      ]
    }, p)
    expect(r.message).toBe('Good bones. Start with the voice.')
    expect(r.works).toEqual(['a', 'b', 'c', 'd'])
    expect(r.points.map((x) => x.fix?.do)).toEqual(['voice', 'tune', undefined, 'add', 'words', 'shorten'])
    expect(r.points.map((x) => x.at)).toEqual([256, 176, undefined, undefined, undefined, undefined])
  })
  it('says so when nothing came back', async () => {
    fake.reply = { message: 'hm', works: 3, points: 'x' }
    expect((await reviewSong({} as AiContext, { project: p, facts })).ok).toBe(false)
  })
})
