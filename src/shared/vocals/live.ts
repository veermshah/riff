// Tuning while you sing. There is no time to look ahead here, so this works
// differently from the tuner for finished takes: the voice is read a touch
// faster or slower than it comes in, and whenever the reader runs out of sound
// (or falls behind) it hops by exactly one period, where the wave looks the
// same. That keeps the added delay under one period of the voice.

import { midiToHz, hzToMidi } from './pitch'
import { nearestInScale } from './scale'
import type { Scale } from '../theory'

export interface LiveTune {
  on: boolean
  scale: Pick<Scale, 'tonic' | 'steps'>
  /** 0..1 */
  strength: number
  /** Seconds. */
  speed: number
  /** Pull to the melody while one is being recorded over. */
  follow: boolean
}

/** The melody on the audio clock (frames), going round if `loop` is set. */
export interface LiveMelody {
  notes: { midi: number; from: number; to: number }[]
  loop?: { from: number; length: number }
}

/** Closest the reader gets to the newest sound, samples: what reading between samples needs. */
const NEAREST = 6

export class LiveTuner {
  private tune: LiveTune = { on: false, scale: { tonic: 0, steps: [0, 2, 4, 5, 7, 9, 11] }, strength: 1, speed: 0.05, follow: false }
  private melody: LiveMelody | null = null

  // The last moments of sound, and how far behind the newest sample the reader is.
  private ring: Float32Array
  private mask: number
  private wrote = 0
  private behind = NEAREST
  /** The reader being faded out after a hop. */
  private old = 0
  private fade = 0
  private fadeLength = 1
  private ratio = 1

  // Pitch, measured on a thinned-out copy.
  private factor: number
  private sr: number
  private low: Float32Array
  private lowMask: number
  private lowWrote = 0
  private sum = 0
  private count = 0
  private smooth1 = 0
  private smooth2 = 0
  private sinceCheck = 0
  private period = 0
  private pitches: number[] = []
  private middle = 0
  private held: number | null = null
  private offset = 0
  private r: Float32Array

  /** Running average of the delay added, in seconds. */
  added = 0

  constructor(private sampleRate: number) {
    const size = 2 ** Math.ceil(Math.log2(sampleRate / 12))
    this.ring = new Float32Array(size)
    this.mask = size - 1
    this.factor = Math.max(1, Math.round(sampleRate / 12000))
    this.sr = sampleRate / this.factor
    const lowSize = 2 ** Math.ceil(Math.log2(this.sr / 12))
    this.low = new Float32Array(lowSize)
    this.lowMask = lowSize - 1
    this.r = new Float32Array(Math.ceil(this.sr / 65) + 3)
  }

  set(tune: LiveTune) {
    this.tune = tune
    this.held = null
  }

  setMelody(m: LiveMelody | null) {
    this.melody = m
  }

  /** `frame` is where on the audio clock the block begins. */
  process(input: Float32Array, output: Float32Array, frame: number) {
    const n = input.length
    if (!this.tune.on) {
      output.set(input)
      this.added = 0
      this.behind = NEAREST
      this.fade = 0
      for (let i = 0; i < n; i++) this.ring[this.wrote++ & this.mask] = input[i]
      return
    }
    const cut = 1 - Math.exp((-2 * Math.PI * 1800) / this.sampleRate)
    for (let i = 0; i < n; i++) {
      this.smooth1 += cut * (input[i] - this.smooth1)
      this.smooth2 += cut * (this.smooth1 - this.smooth2)
      this.sum += this.smooth2
      if (++this.count === this.factor) {
        this.low[this.lowWrote++ & this.lowMask] = this.sum / this.factor
        this.sum = this.count = 0
      }
    }
    this.sinceCheck += n
    if (this.sinceCheck >= this.sampleRate * 0.004) {
      this.listen()
      this.aim(this.sinceCheck / this.sampleRate, frame)
      this.sinceCheck = 0
    }

    for (let i = 0; i < n; i++) {
      this.ring[this.wrote++ & this.mask] = input[i]
      this.behind += 1 - this.ratio
      const T = this.period
      if (this.fade <= 0) {
        // One period further on or back, the wave is the same.
        const hop = !T ? 0 : this.behind < NEAREST ? T : this.behind > NEAREST + T * 1.05 ? -T : 0
        if (hop) {
          this.old = this.behind
          this.behind += hop
          this.fade = this.fadeLength = Math.max(24, Math.round(T * 0.7))
        } else if (this.behind < NEAREST) this.behind = NEAREST
      }
      let v = this.read(this.behind)
      if (this.fade > 0) {
        this.old = Math.max(NEAREST - 2, this.old + 1 - this.ratio)
        const w = 0.5 - 0.5 * Math.cos((Math.PI * this.fade) / this.fadeLength)
        v += (this.read(this.old) - v) * w
        this.fade--
      }
      output[i] = v
    }
    this.added += (this.behind / this.sampleRate - this.added) * 0.02
  }

  /** Reads between samples, `back` samples before the newest (6-point, third-order). */
  private read(back: number): number {
    const p = this.wrote - 1 - back
    const i = Math.floor(p)
    const u = p - i
    const x = this.ring, m = this.mask
    const a = x[(i - 2) & m], b = x[(i - 1) & m], c = x[i & m], d = x[(i + 1) & m], e = x[(i + 2) & m], f = x[(i + 3) & m]
    // Lagrange through six points.
    const u1 = u + 1, u2 = u + 2, v1 = u - 1, v2 = u - 2, v3 = u - 3
    return (
      (-a * u1 * u * v1 * v2 * v3) / 120 + (b * u2 * u * v1 * v2 * v3) / 24 - (c * u2 * u1 * v1 * v2 * v3) / 12 +
      (d * u2 * u1 * u * v2 * v3) / 12 - (e * u2 * u1 * u * v1 * v3) / 24 + (f * u2 * u1 * u * v1 * v2) / 120
    )
  }

  /** Find the pitch of the last few periods. */
  private listen() {
    const { low, lowMask, sr, r } = this
    const lo = Math.max(3, Math.floor(sr / 1000))
    const hi = Math.min(r.length - 2, Math.ceil(sr / 70))
    const end = this.lowWrote
    const at = (i: number) => low[i & lowMask]
    let top = 0
    let loud = 0
    for (let i = 1; i <= hi; i++) loud += at(end - i) ** 2
    loud = Math.sqrt(loud / hi)
    if (loud > 0.0015) {
      for (let tau = lo - 1; tau <= hi + 1; tau++) {
        // High voices need less time to be sure, so they are followed more closely.
        const W = Math.max(tau, Math.round(sr * 0.0075))
        let c = 0, e = 1e-9
        for (let j = 1; j <= W; j++) {
          const u = at(end - j), v = at(end - j - tau)
          c += u * v
          e += u * u + v * v
        }
        r[tau] = (2 * c) / e
        if (tau >= lo && tau <= hi && r[tau] > top) top = r[tau]
      }
    }
    let best = 0
    let score = 0
    if (top > (this.period ? 0.6 : 0.75)) {
      for (let tau = lo; tau <= hi; tau++) {
        if (r[tau] < 0.5 || r[tau] < r[tau - 1] || r[tau] <= r[tau + 1]) continue
        const near = this.period ? Math.abs(Math.log2((tau * this.factor) / this.period)) : 0
        const s = r[tau] - 0.05 * Math.log2(tau / lo) - 0.12 * Math.min(1, near)
        if (!best || s > score) { best = tau; score = s }
      }
    }
    if (!best) {
      this.period = 0
      this.pitches.length = 0
      this.held = null
      return
    }
    const den = r[best - 1] - 2 * r[best] + r[best + 1]
    const T = (best + (den < 0 ? (0.5 * (r[best - 1] - r[best + 1])) / den : 0)) * this.factor
    // One slip in three is outvoted.
    this.pitches.push(hzToMidi(this.sampleRate / T))
    if (this.pitches.length > 3) this.pitches.shift()
    const mid = [...this.pitches].sort((a, b) => a - b)[this.pitches.length >> 1]
    const fresh = !this.period
    this.period = this.sampleRate / midiToHz(mid)
    this.middle = fresh || Math.abs(mid - this.middle) > 0.7 ? mid : this.middle + (mid - this.middle) * 0.05
  }

  /** Decide which note is meant and glide towards it. */
  private aim(dt: number, frame: number) {
    const { strength, speed, scale } = this.tune
    if (!this.period) {
      this.offset *= 0.8
      this.ratio = 1
      return
    }
    const now = hzToMidi(this.sampleRate / this.period)
    // Slow settings look at the middle of the vibrato, fast ones at every turn of it.
    const slow = Math.min(1, speed / 0.08)
    const m = now + (this.middle - now) * slow
    let target = this.written(m, frame)
    if (target === null) target = this.held !== null && Math.abs(m - this.held) < 0.65 && nearestInScale(this.held, scale) === this.held ? this.held : nearestInScale(m, scale)
    this.held = target
    const want = (target - m) * strength
    this.offset += (want - this.offset) * (speed <= 0.002 ? 1 : 1 - Math.exp(-dt / speed))
    this.ratio = 2 ** (Math.max(-7, Math.min(7, this.offset)) / 12)
  }

  private written(m: number, frame: number): number | null {
    if (!this.melody || !this.tune.follow) return null
    const { notes, loop } = this.melody
    const at = loop && frame > loop.from ? loop.from + ((frame - loop.from) % loop.length) : frame
    const early = this.sampleRate * 0.08
    for (const n of notes) {
      if (at < n.from - early || at >= n.to) continue
      const t = n.midi + 12 * Math.round((m - n.midi) / 12)
      if (Math.abs(t - m) <= 2.5) return t
    }
    return null
  }
}
