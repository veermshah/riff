import { fromDb } from './level'

/** What the knob (0..1) means: sound quieter than this is taken for the room, dB. */
export const gateThreshold = (amount: number) => -72 + 47 * amount
/** The knob position for a threshold in dB. */
export const gateAmount = (threshold: number) => Math.min(1, Math.max(0, (threshold + 72) / 47))

/** The room is turned down, not cut off, so it never sounds like a dropout. */
const CLOSED = fromDb(-28)
const HOLD = 0.14

/** Turns the room down between lines. It opens before the first consonant is over and has no delay. */
export class Gate {
  private env = 0
  private gain = 1
  private open = true
  private held = 0
  private on = 0
  private off = 0
  private amt = 0
  private fall: number
  private rise: number
  private close: number

  constructor(private sampleRate: number) {
    const k = (s: number) => 1 - Math.exp(-1 / (s * sampleRate))
    this.fall = k(0.012)
    this.rise = k(0.0012)
    this.close = k(0.09)
  }

  set amount(v: number) {
    this.amt = v
    this.on = fromDb(gateThreshold(v))
    // Closing takes a clearly quieter sound than opening, so it doesn't flutter.
    this.off = this.on * fromDb(-5)
  }

  process(channels: Float32Array[]) {
    if (this.amt <= 0 || !channels.length) return
    const n = channels[0].length
    for (let i = 0; i < n; i++) {
      let v = 0
      for (let c = 0; c < channels.length; c++) v = Math.max(v, Math.abs(channels[c][i]))
      this.env = v > this.env ? v : this.env + (v - this.env) * this.fall
      if (this.env >= this.on) {
        this.open = true
        this.held = HOLD * this.sampleRate
      } else if (this.env < this.off && this.held-- <= 0) this.open = false
      this.gain += this.open ? (1 - this.gain) * this.rise : (CLOSED - this.gain) * this.close
      for (let c = 0; c < channels.length; c++) channels[c][i] *= this.gain
    }
  }
}
