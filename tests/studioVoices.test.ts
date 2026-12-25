import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Note } from '@shared/song'

// The studio synths, played into a stand-in for the browser's audio that only
// writes down what was asked of it. How they sound is checked in a real browser.

vi.mock('tone', () => ({
  connect: (a: { connect(b: unknown): void }, b: unknown) => a.connect(b),
  dbToGain: (d: number) => 10 ** (d / 20),
  MonoSynth: class {}, PolySynth: class {}
}))

type Event = [what: string, value: number, time: number]
class FakeParam {
  value = 0
  events: Event[] = []
  setValueAtTime(v: number, t: number) { this.events.push(['set', v, t]) }
  linearRampToValueAtTime(v: number, t: number) { this.events.push(['ramp', v, t]) }
  setTargetAtTime(v: number, t: number) { this.events.push(['toward', v, t]) }
  cancelScheduledValues(t: number) {
    if (!Number.isFinite(t)) throw new TypeError('non-finite')
    this.events = this.events.filter((e) => e[2] < t)
  }
}
class FakeNode {
  gain = new FakeParam(); frequency = new FakeParam(); detune = new FakeParam(); offset = new FakeParam(); Q = new FakeParam(); delayTime = new FakeParam(); playbackRate = new FakeParam()
  started: number | null = null
  stopped: number | null = null
  constructor(readonly kind: string) {}
  connect() { return this }
  disconnect() {}
  setPeriodicWave() {}
  start(t = 0) { this.started = t }
  stop(t = 0) {
    if (!Number.isFinite(t)) throw new TypeError('non-finite')
    this.stopped = t
  }
}
class FakeContext {
  now = 0
  nodes: FakeNode[] = []
  get currentTime() { return this.now }
  immediate() { return this.now }
  private make(kind: string) { const n = new FakeNode(kind); this.nodes.push(n); return n }
  createGain() { return this.make('gain') }
  createOscillator() { return this.make('osc') }
  createBiquadFilter() { return this.make('filter') }
  createWaveShaper() { return this.make('shaper') }
  createConstantSource() { return this.make('constant') }
  createDelay() { return this.make('delay') }
  createChannelMerger() { return this.make('merger') }
  createPeriodicWave() { return {} }
}

const { makeVoice } = await import('../src/renderer/src/lib/voices')

let ctx: FakeContext
const voice = (id: Parameters<typeof makeVoice>[0]) => makeVoice(id, { context: ctx } as never)
const note = (pitch: string, start: number, length: number, velocity = 0.8): Note => ({ pitch, start, length, velocity })
/** Oscillators struck for notes, not the slow ones that run all the time. */
const strikes = () => ctx.nodes.filter((n) => n.kind === 'osc' && n.stopped !== null)
const SEC = 0.125
beforeEach(() => { ctx = new FakeContext() })

describe('808 bass', () => {
  const play = (...notes: Note[]) => {
    const v = voice('sub-808')
    for (const n of notes) {
      ctx.now = Math.max(0, n.start * SEC - 0.1)
      v.trigger(n, n.start * SEC, SEC)
    }
    return v
  }

  it('slides between notes that touch or overlap', () => {
    play(note('E1', 0, 4), note('G1', 4, 4), note('C2', 6, 4))
    expect(strikes()).toHaveLength(1)
    const [osc] = strikes()
    const aims = osc.frequency.events.filter((e) => e[0] === 'toward').map(([, hz, t]) => [Math.round(hz * 10) / 10, t])
    expect(aims).toEqual([[41.2, 0], [49, 0.5], [65.4, 0.75]])
    // One long note: it is let go once, at the end of the last one.
    expect(osc.stopped).toBeCloseTo(10 * SEC + 0.29)
  })

  it('strikes again after a gap, and when the same note comes back', () => {
    play(note('E1', 0, 3), note('G1', 4, 4), note('G1', 8, 4))
    expect(strikes().map((o) => o.started)).toEqual([0, 0.5, 1])
  })

  it('still slides when swing pushes the next note late', () => {
    const v = voice('sub-808')
    v.trigger(note('E1', 0, 3), 0, SEC)
    v.trigger(note('A1', 3, 3), 3 * SEC + SEC * 0.3, SEC)
    expect(strikes()).toHaveLength(1)
  })

  it('slides up and back down under the fingers', () => {
    const v = voice('sub-808')
    v.attack('E1', 0.8)
    ctx.now = 0.5
    v.attack('B1', 0.8)
    ctx.now = 1
    v.release('B1')
    ctx.now = 1.5
    v.release('E1')
    expect(strikes()).toHaveLength(1)
    const aims = strikes()[0].frequency.events.filter((e) => e[0] === 'toward').map(([, hz]) => Math.round(hz * 10) / 10)
    expect(aims).toEqual([41.2, 61.7, 41.2])
    expect(strikes()[0].stopped).toBeCloseTo(1.795)
  })
})

describe('studio synths', () => {
  it('make room for a new note by ending the oldest, and never drop one', () => {
    const v = voice('soft-lead')
    for (const [i, p] of ['C4', 'D4', 'E4', 'F4', 'G4', 'A4'].entries()) v.trigger(note(p, i, 16), i * SEC, SEC)
    // Two oscillators each.
    const notes = strikes().filter((_, i) => i % 2 === 0)
    expect(notes).toHaveLength(6)
    expect(notes[0].stopped).toBeCloseTo(4 * SEC + 0.01)
    expect(notes[1].stopped).toBeCloseTo(5 * SEC + 0.01)
    expect(notes[5].stopped!).toBeGreaterThan(20 * SEC)
  })

  it('go back to the key still held when a bass plays one note at a time', () => {
    const v = voice('pulse-bass')
    v.attack('E2', 0.8)
    ctx.now = 0.5
    v.attack('G2', 0.8)
    ctx.now = 1
    v.release('G2')
    expect(ctx.nodes.filter((n) => n.kind === 'osc' && n.started !== null).map((n) => Math.round(n.frequency.value)).filter((_, i) => i % 2 === 0)).toEqual([82, 98, 82])
  })

  it('all play, fall silent on request and can be thrown away', () => {
    for (const id of ['sub-808', 'pulse-bass', 'warm-poly', 'glass-bells', 'dark-pad', 'soft-lead'] as const) {
      ctx = new FakeContext()
      const v = voice(id)
      v.trigger(note('C3', 0, 8), 0, SEC)
      v.trigger(note('not a note', 0, 8), 0, SEC)
      expect(strikes().length, id).toBeGreaterThan(0)
      ctx.now = 0.2
      v.hush()
      for (const o of strikes()) expect(o.stopped, id).toBeLessThan(0.3)
      v.attack('E3', 0.7)
      v.release('E3')
      expect(() => v.dispose()).not.toThrow()
    }
  })
})
