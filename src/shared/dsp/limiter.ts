import { between, REACH } from './truePeak'
import { fromDb } from './level'

/** How far ahead the limiter looks, in seconds. The sound comes out this much later. */
export const LOOKAHEAD = 0.006

/** How much of its recent average cut the limiter keeps between hits. */
const STEADY = 0.35

export const limiterDelay = (sampleRate: number) => Math.round(LOOKAHEAD * sampleRate)

/**
 * Keeps the true peak under a ceiling. It sees peaks coming and turns down
 * smoothly before them. After a single hit it recovers quickly; when the music
 * stays loud it settles at a steady level instead of pumping with every beat.
 */
export class Limiter {
  /** Linear. */
  private ceiling = fromDb(-1)
  readonly delay: number
  /** Deepest cut since it was last read, dB. */
  deepest = 0
  /** Samples the gain is averaged over, and (one more) the peaks it looks at. */
  private hold: number
  private window: number
  private ring: Float32Array[]
  private size: number
  private at = 0
  private peaks: Float32Array
  /** Indexes of samples that may set the lowest gain, in order. */
  private queue: Int32Array
  private head = 0
  private tail = 0
  private smooth: Float64Array
  private sum: number
  private cut = 0
  private average = 0
  private t = 0
  private fast: number
  private slowIn: number
  private slowOut: number

  constructor(sampleRate: number, channels = 2) {
    this.delay = limiterDelay(sampleRate)
    this.hold = this.delay - REACH + 1
    this.window = this.hold + 1
    // The ring is written twice over, so any stretch of it can be read in one piece.
    this.size = this.delay + 2 * REACH
    this.ring = Array.from({ length: channels }, () => new Float32Array(this.size * 2))
    this.peaks = new Float32Array(this.window)
    this.queue = new Int32Array(this.window + 1)
    this.smooth = new Float64Array(this.hold).fill(1)
    this.sum = this.hold
    const k = (seconds: number) => 1 - Math.exp(-1 / (seconds * sampleRate))
    this.fast = k(0.06)
    this.slowIn = k(0.25)
    this.slowOut = k(0.7)
  }

  set(ceilingDb: number) {
    this.ceiling = fromDb(ceilingDb)
  }

  /** Process in place. What comes out is `delay` samples late. */
  process(channels: Float32Array[], n = channels[0]?.length ?? 0) {
    const { ring, size, hold, window, delay, peaks, queue, smooth } = this
    const ceiling = this.ceiling
    const near = ceiling * 0.6
    const slots = queue.length
    for (let i = 0; i < n; i++) {
      const w = this.at
      // The gap REACH samples back is the newest one with enough on either side.
      const g = w + size - REACH
      let p = 0
      for (let c = 0; c < ring.length; c++) {
        const r = ring[c]
        const v = (channels[c] ?? channels[0])[i]
        r[w] = v
        r[w + size] = v
        const a = Math.abs(r[g])
        const b = Math.abs(r[g + 1])
        if (a > p) p = a
        if (b > p) p = b
        if (a > near || b > near) {
          const m = between(r, g)
          if (m > p) p = m
        }
      }
      const t = this.t++
      const slot = t % hold
      peaks[t % window] = p
      // The loudest peak in the window.
      while (this.head !== this.tail && peaks[queue[(this.tail + slots - 1) % slots] % window] <= p) this.tail = (this.tail + slots - 1) % slots
      queue[this.tail] = t
      this.tail = (this.tail + 1) % slots
      if (queue[this.head] <= t - window) this.head = (this.head + 1) % slots
      const top = peaks[queue[this.head] % window]

      const need = top > ceiling ? 20 * Math.log10(top / ceiling) : 0
      // Recover towards what the music has needed lately, not all the way.
      let cut = this.cut + (Math.min(this.average * STEADY, this.cut) - this.cut) * this.fast
      if (cut < need) cut = need
      if (cut < 1e-6) cut = 0
      this.cut = cut
      this.average += (cut - this.average) * (cut > this.average ? this.slowIn : this.slowOut)
      const gain = cut ? Math.pow(10, -cut / 20) : 1
      this.sum += gain - smooth[slot]
      smooth[slot] = gain
      const now = Math.min(1, this.sum / hold)
      if (cut > this.deepest) this.deepest = cut

      const out = w + size - delay
      for (let c = 0; c < channels.length; c++) channels[c][i] = ring[Math.min(c, ring.length - 1)][out] * now
      this.at = w + 1 === size ? 0 : w + 1
    }
    // Rounding errors would otherwise pile up over a long session.
    if (this.t % (1 << 20) < n) this.sum = smooth.reduce((a, b) => a + b, 0)
    if (this.t > 1 << 30) this.restart()
  }

  /** Keep the sample counter small; called in the middle of a song it changes nothing. */
  private restart() {
    const round = this.hold * this.window
    const back = (Math.floor(this.t / round) - 1) * round
    this.t -= back
    for (let i = this.head; i !== this.tail; i = (i + 1) % this.queue.length) this.queue[i] -= back
  }
}
