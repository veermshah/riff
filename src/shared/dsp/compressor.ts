// A one-knob compressor with no delay, so a compressed channel stays in time
// with the others. (The browser's own compressor holds sound back 6 ms.)

const db = (v: number) => (v > 1e-6 ? 20 * Math.log10(v) : -120)
const gain = (v: number) => Math.pow(10, v / 20)

/** What the knob (0..1) means. */
export function compressorCurve(amount: number) {
  const threshold = -10 - 22 * amount
  const ratio = 1.5 + 4.5 * amount
  // Give back about half of what a loud signal loses, so turning the knob doesn't just turn it down.
  return { threshold, ratio, makeup: (-threshold * (1 - 1 / ratio)) / 2 }
}

export class Compressor {
  /** 0..1 */
  amount = 0
  private env = 0
  private attack: number
  private release: number

  constructor(sampleRate: number) {
    this.attack = Math.exp(-1 / (0.008 * sampleRate))
    this.release = Math.exp(-1 / (0.12 * sampleRate))
  }

  /** Process channels in place; they are linked, so the stereo picture holds still. */
  process(channels: Float32Array[]) {
    if (this.amount <= 0 || !channels.length) return
    const { threshold, ratio, makeup } = compressorCurve(this.amount)
    const knee = 6
    const n = channels[0].length
    for (let i = 0; i < n; i++) {
      let peak = 0
      for (const ch of channels) peak = Math.max(peak, Math.abs(ch[i]))
      const over = db(peak) - threshold
      const cut = over <= -knee / 2 ? 0 : over >= knee / 2 ? over * (1 - 1 / ratio) : ((over + knee / 2) ** 2 / (2 * knee)) * (1 - 1 / ratio)
      const k = cut > this.env ? this.attack : this.release
      this.env = cut + (this.env - cut) * k
      const g = gain(makeup - this.env)
      for (const ch of channels) ch[i] *= g
    }
  }
}
