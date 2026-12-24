import { biquad, Filter } from './biquad'
import { fromDb } from './level'

/** What mastering does before the limiter. */
export interface Polish {
  /** Gentle tone correction, dB. */
  low: number
  high: number
  /** Loudness (LUFS) above which the whole mix is held together a little; null leaves it alone. */
  glue: number | null
  /** Level (dB) above which hits are held back, bass apart from the rest so a kick doesn't duck the song; null leaves them alone. */
  hits: number | null
  /** dB */
  gain: number
}

export const NO_POLISH: Polish = { low: 0, high: 0, glue: null, hits: null, gain: 0 }

const RATIO = 1.7
const KNEE = 8
const MOST = 3
const SPLIT = 160
const HITS_RATIO = 4
const HITS_MOST = 10

/** Two halves of the sound that add up to the whole, each with its own hits held back. */
class Tamer {
  /** Per channel: two low-passes, two high-passes. */
  private split: Filter[][]
  private cuts = [0, 0]
  private attack: number
  private release: number
  deepest = 0

  constructor(sampleRate: number, channels: number) {
    this.split = Array.from({ length: channels }, () => (['lowpass', 'lowpass', 'highpass', 'highpass'] as const).map((s) => new Filter(biquad(s, SPLIT, sampleRate))))
    this.attack = 1 - Math.exp(-1 / (0.001 * sampleRate))
    this.release = 1 - Math.exp(-1 / (0.13 * sampleRate))
  }

  process(x: Float32Array[], n: number, over: number, low: Float32Array[]) {
    this.split.forEach(([a, b, c, d], k) => {
      low[k].set(x[k].subarray(0, n))
      a.run(low[k], n)
      b.run(low[k], n)
      c.run(x[k], n)
      d.run(x[k], n)
    })
    const limit = fromDb(over)
    for (const [band, parts] of [low, x].entries()) {
      let cut = this.cuts[band]
      for (let i = 0; i < n; i++) {
        let peak = 0
        for (let c = 0; c < parts.length; c++) peak = Math.max(peak, Math.abs(parts[c][i]))
        const want = peak > limit ? Math.min(HITS_MOST, 20 * Math.log10(peak / limit) * (1 - 1 / HITS_RATIO)) : 0
        cut += (want - cut) * (want > cut ? this.attack : this.release)
        if (cut < 1e-4) { cut = 0; continue }
        if (cut > this.deepest) this.deepest = cut
        const g = Math.pow(10, -cut / 20)
        for (let c = 0; c < parts.length; c++) parts[c][i] *= g
      }
      this.cuts[band] = cut
    }
    for (let c = 0; c < x.length; c++) for (let i = 0; i < n; i++) x[c][i] += low[c][i]
  }
}

/** Tone, glue compression and gain for the whole mix, with no delay. */
export class Polisher {
  /** Deepest cut of the glue compressor since it was last read, dB. */
  deepest = 0
  /** The same for hits. */
  get held() { return this.tamer?.deepest ?? 0 }
  private p: Polish = NO_POLISH
  private tone: Filter[][] = []
  private tamer: Tamer | null = null
  private low: Float32Array[]
  private ears: Filter[]
  private power = 0
  private cut = 0
  private gain = 1
  private ka: number
  private kr: number
  private kp: number
  private kg: number

  constructor(private sampleRate: number, private channels = 2) {
    // Deep bass would otherwise duck everything else.
    this.ears = Array.from({ length: channels }, () => new Filter(biquad('highpass', 110, sampleRate)))
    this.low = Array.from({ length: channels }, () => new Float32Array(0))
    const k = (s: number) => 1 - Math.exp(-1 / (s * sampleRate))
    this.kp = k(0.02)
    this.ka = k(0.03)
    this.kr = k(0.25)
    this.kg = k(0.02)
  }

  set(p: Polish, now = false) {
    if (p.low !== this.p.low || p.high !== this.p.high) {
      this.tone = Array.from({ length: this.channels }, () => [
        ...(p.low ? [new Filter(biquad('lowshelf', 140, this.sampleRate, { gain: p.low }))] : []),
        ...(p.high ? [new Filter(biquad('highshelf', 5500, this.sampleRate, { gain: p.high }))] : [])
      ])
    }
    if (p.hits !== null) this.tamer ??= new Tamer(this.sampleRate, this.channels)
    this.p = p
    if (now) this.gain = fromDb(p.gain)
  }

  process(channels: Float32Array[], n = channels[0].length) {
    const { p, ears } = this
    this.tone.forEach((list, c) => { for (const f of list) if (channels[c]) f.run(channels[c], n) })
    if (p.hits !== null && this.tamer) {
      if (this.low[0].length < n) this.low = this.low.map(() => new Float32Array(n))
      this.tamer.process(channels, n, p.hits, this.low)
    }
    const to = fromDb(p.gain)
    if (p.glue === null && this.gain === to) {
      if (to !== 1) for (const x of channels) for (let i = 0; i < n; i++) x[i] *= to
      return
    }
    for (let i = 0; i < n; i++) {
      let g = 1
      if (p.glue !== null) {
        let e = 0
        for (let c = 0; c < channels.length; c++) e += ears[c].next(channels[c][i]) ** 2
        this.power += (e - this.power) * this.kp
        const over = 10 * Math.log10(this.power + 1e-12) - 0.7 - p.glue
        const want = over <= -KNEE / 2 ? 0 : Math.min(MOST, (over >= KNEE / 2 ? over : (over + KNEE / 2) ** 2 / (2 * KNEE)) * (1 - 1 / RATIO))
        this.cut += (want - this.cut) * (want > this.cut ? this.ka : this.kr)
        if (this.cut > this.deepest) this.deepest = this.cut
        g = fromDb(-this.cut)
      }
      this.gain += (to - this.gain) * this.kg
      if (Math.abs(this.gain - to) < 1e-6) this.gain = to
      g *= this.gain
      for (let c = 0; c < channels.length; c++) channels[c][i] *= g
    }
  }
}
