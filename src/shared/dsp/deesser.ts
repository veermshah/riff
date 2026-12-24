import { biquad, Filter } from './biquad'

const SPLIT = 5200

/**
 * Softens sharp S and T sounds. It looks at how much of the voice is hiss at
 * each moment, not how loud it is, so it works the same on quiet and loud takes.
 */
export class DeEsser {
  /** 0..1 */
  amount = 0
  private bands: Filter[][]
  private hiss = 0
  private whole = 0
  private cut = 0
  private follow: number
  private attack: number
  private release: number

  constructor(sampleRate: number, channels = 2) {
    this.bands = Array.from({ length: channels }, () => [new Filter(biquad('highpass', SPLIT, sampleRate, { q: 0.6 }))])
    const k = (s: number) => 1 - Math.exp(-1 / (s * sampleRate))
    this.follow = k(0.004)
    this.attack = k(0.0015)
    this.release = k(0.05)
  }

  process(channels: Float32Array[]) {
    if (this.amount <= 0 || !channels.length) return
    const threshold = -5 - 11 * this.amount
    const most = 4 + 10 * this.amount
    const n = channels[0].length
    const high = this.high
    for (let i = 0; i < n; i++) {
      let [h, w] = [0, 0]
      for (let c = 0; c < channels.length; c++) {
        const v = channels[c][i]
        high[c] = this.bands[c][0].next(v)
        h += high[c] * high[c]
        w += v * v
      }
      this.hiss += (h - this.hiss) * this.follow
      this.whole += (w - this.whole) * this.follow
      // Below this it's just the room.
      const share = this.whole > 1e-7 ? 10 * Math.log10(this.hiss / this.whole + 1e-12) : -120
      const want = share > threshold ? Math.min(most, (share - threshold) * 1.6) : 0
      this.cut += (want - this.cut) * (want > this.cut ? this.attack : this.release)
      if (this.cut < 0.01) continue
      const less = 1 - Math.pow(10, -this.cut / 20)
      for (let c = 0; c < channels.length; c++) channels[c][i] -= high[c] * less
    }
  }

  private high = [0, 0]
}
