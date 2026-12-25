import { describe, expect, it } from 'vitest'
import { balanced, jobOf, normalizeWish, startingSound } from '../src/shared/finish'
import { FLAT, partMix } from '../src/shared/mixer'
import { fromLoop, normalizeProject } from '../src/shared/project'
import type { Instrument } from '../src/shared/song'

const n = (pitch: string, start: number, length = 2) => ({ pitch, start, length, velocity: 0.8 })
const part = (name: string, instrument: Instrument) => ({ name, instrument })

describe('jobs', () => {
  it('come from what a part plays, not only from its instrument', () => {
    expect(jobOf(part('Kit', 'drums'))).toBe('drums')
    expect(jobOf(part('Low', 'bass'))).toBe('bass')
    expect(jobOf(part('Vocal', 'lead'))).toBe('guide')
    expect(jobOf(part('Keys', 'piano'))).toBe('chords')
    expect(jobOf(part('Strings', 'strings'))).toBe('pad')
    expect(jobOf(part('Hook', 'flute'))).toBe('color')
    const held = [0, 16, 32, 48].flatMap((s) => [n('C4', s, 16), n('E4', s, 16)])
    expect(jobOf(part('Organ', 'organ'), held)).toBe('pad')
    expect(jobOf(part('Bells', 'flute'), [0, 2, 4, 6].map((s) => n('C5', s)))).toBe('color')
  })
})

describe('where an instrument starts', () => {
  it('keeps the bass in the middle and dry, whatever was asked', () => {
    const { mix } = startingSound(part('Bass', 'bass'), { pan: 1, room: 1, echo: 1, width: 1 })
    expect(partMix({ instrument: 'bass', mix })).toMatchObject({ pan: 0, delay: 0 })
    expect(mix!.reverb).toBeLessThan(0.15)
    expect(mix!.width).toBeLessThan(0.2)
  })
  it('seats instruments that share a job on different sides', () => {
    const pans = [0, 1].map((seat) => startingSound(part('Keys', 'piano'), {}, undefined, seat).mix!.pan!)
    expect(pans[0] * pans[1]).toBeLessThan(0)
  })
  it('follows the style, and only stores what differs from nothing', () => {
    const { mix, feel } = startingSound(part('Pad', 'pad'), { tone: -1, tape: 0.5, pump: 0.6, loose: 0, late: 0.4 })
    expect(mix).toMatchObject({ tape: 0.5, duck: 0.6 })
    expect(mix!.highCut).toBeGreaterThan(1500)
    expect(mix!.highCut).toBeLessThan(2500)
    expect(feel).toEqual({ late: 0.4 })
    for (const [k, v] of Object.entries(mix!)) expect(v).not.toBe(FLAT[k as keyof typeof FLAT])
  })
  it('ignores nonsense', () => {
    expect(normalizeWish({ pan: 9, dirt: 'x', room: -3, loose: NaN, other: 1 })).toEqual({ pan: 1, room: 0 })
    expect(normalizeWish(null)).toEqual({})
  })
})

describe('studio instruments', () => {
  it('come with some room, and stay dry when that was asked for', () => {
    expect(partMix({ instrument: 'chamber-strings' }).reverb).toBeGreaterThan(0)
    const { mix } = startingSound(part('Pad', 'dark-pad'), { room: 0 })
    expect(partMix({ instrument: 'dark-pad', mix }).reverb).toBe(0)
  })
})

describe('balanced', () => {
  const song = () => normalizeProject(fromLoop({
    bars: 1, tracks: [
      { id: 'd', name: 'Drums', instrument: 'drums', volume: 0.8, notes: [n('kick', 0)] },
      { id: 'b', name: 'Bass', instrument: 'bass', volume: 0.8, notes: [n('C2', 0)] },
      { id: 'k', name: 'Keys', instrument: 'piano', volume: 0.8, notes: [n('C4', 0)] },
      { id: 'q', name: 'Quiet', instrument: 'flute', volume: 0.8, mix: { gain: 3, pan: 0.2 }, notes: [n('C5', 0)] }
    ]
  }))
  const loud = new Map([['d', -10], ['b', -30], ['k', -18], ['q', -40]])
  const level = (p: ReturnType<typeof song>, id: string) => {
    const x = p.parts.find((y) => y.id === id)!
    return loud.get(id)! + 20 * Math.log10(x.volume) + (x.mix?.gain ?? 0)
  }

  it('brings every instrument to the level its job calls for', () => {
    const p = balanced(song(), loud, ['d', 'b', 'k', 'q'])
    expect(level(p, 'd')).toBeCloseTo(-20, 0)
    expect(level(p, 'b')).toBeCloseTo(-21.5, 0)
    expect(level(p, 'k')).toBeCloseTo(-25.5, 0)
    for (const x of p.parts) expect(x.volume).toBeLessThanOrEqual(1)
    expect(p.parts.find((x) => x.id === 'q')!.mix).toMatchObject({ gain: 12, pan: 0.2 })
  })
  it('leaves the faders of everything else alone, and fits newcomers to them', () => {
    const p = song()
    const next = balanced(p, loud, ['k'])
    expect(next.parts.filter((x) => x.id !== 'k')).toEqual(p.parts.filter((x) => x.id !== 'k'))
    // The others sit low, so the new one does too.
    expect(level(next, 'k')).toBeLessThan(-25.5)
  })
  it('keeps some of a difference that was meant', () => {
    const p = song()
    p.parts[2] = { ...p.parts[2], volume: 0.4 }
    expect(level(balanced(p, loud, ['d', 'b', 'k', 'q']), 'k')).toBeCloseTo(-27.9, 0)
  })
  it('holds an 808 back, because its lowest notes barely count in LUFS', () => {
    const p = song()
    p.parts[1] = { ...p.parts[1], instrument: 'sub-808' }
    expect(level(balanced(p, loud, ['d', 'b', 'k', 'q']), 'b')).toBeCloseTo(-24, 0)
  })
  it('skips what makes no sound', () => {
    const p = song()
    expect(balanced(p, new Map([['d', -Infinity]]), ['d'])).toEqual(p)
  })
})
