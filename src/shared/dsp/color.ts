// The colour of a channel: saturation, a wide chorus and worn tape. All of it
// is worked out from the sound and the clock alone, so a song renders the same
// every time and stems add up to the mix.

/** Even at full strength the level stays about where it was. */
const REFERENCE = 0.22

/** ln(cosh(x)), without overflowing: what tanh is the slope of. */
const logCosh = (x: number) => {
  const a = Math.abs(x)
  return a + Math.log1p(Math.exp(-2 * a)) - Math.LN2
}

/** Tape and valve style saturation. */
export class Drive {
  /** 0..1 */
  amount = 0
  private last = [0, 0]
  /** Keeps the lean of the curve from adding a constant offset. */
  private dc = [0, 0]
  private was = [0, 0]
  private hold: number

  constructor(sampleRate: number) {
    this.hold = Math.exp((-2 * Math.PI * 12) / sampleRate)
  }

  process(channels: Float32Array[]) {
    if (this.amount <= 0) return
    const push = 1 + 14 * this.amount ** 2 + 2 * this.amount
    // Leaning to one side adds the even harmonics that sound warm.
    const lean = 0.18 * this.amount
    const flat = Math.tanh(lean)
    const level = REFERENCE / ((Math.tanh(push * REFERENCE + lean) - Math.tanh(-push * REFERENCE + lean)) / 2)
    channels.forEach((x, c) => {
      let last = this.last[c]
      let was = this.was[c]
      let dc = this.dc[c]
      for (let i = 0; i < x.length; i++) {
        const v = push * x[i] + lean
        // The average of the curve between two samples instead of the curve at each:
        // new overtones above what the file can hold would fold back as noise.
        const d = v - last
        const y = (Math.abs(d) > 1e-4 ? (logCosh(v) - logCosh(last)) / d : Math.tanh((v + last) / 2)) - flat
        last = v
        dc = y - was + this.hold * dc
        was = y
        x[i] = dc * level
      }
      this.last[c] = last
      this.was[c] = was
      this.dc[c] = Math.abs(dc) < 1e-20 ? 0 : dc
    })
  }
}

/** A short delay line read at a moving point. */
class Line {
  private buffer: Float32Array
  private at = 0
  constructor(seconds: number, private sampleRate: number) {
    this.buffer = new Float32Array(Math.ceil(seconds * sampleRate) + 4)
  }
  write(x: number) {
    this.buffer[this.at] = x
    this.at = (this.at + 1) % this.buffer.length
  }
  /** What went in `seconds` ago, between samples if need be. */
  read(seconds: number): number {
    const n = this.buffer.length
    const back = Math.min(n - 3, Math.max(1, seconds * this.sampleRate))
    const whole = Math.floor(back)
    const f = back - whole
    const i = this.at - 1 - whole + 2 * n
    const [a, b, c, d] = [this.buffer[(i + 1) % n], this.buffer[i % n], this.buffer[(i - 1) % n], this.buffer[(i - 2) % n]]
    // A curve through four points: straight lines between samples would dull the top.
    return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))
  }
}

const turn = 2 * Math.PI

/** Two slowly moving copies, one to each side. */
export class Width {
  amount = 0
  private line: Line
  private t = 0
  constructor(private sampleRate: number) {
    this.line = new Line(0.03, sampleRate)
  }

  /** `from` is the time of the first sample, in seconds. */
  process(channels: Float32Array[], from: number) {
    if (this.amount <= 0 || channels.length < 2) return
    const [l, r] = channels
    const wet = 0.55 * this.amount
    const dry = 1 - 0.22 * this.amount
    this.t = from
    for (let i = 0; i < l.length; i++) {
      const sway = Math.sin(turn * 0.55 * this.t)
      this.line.write((l[i] + r[i]) / 2)
      const a = this.line.read(0.011 + 0.0028 * sway)
      const b = this.line.read(0.0145 - 0.0028 * sway)
      l[i] = l[i] * dry + a * wet
      r[i] = r[i] * dry + b * wet
      this.t += 1 / this.sampleRate
    }
  }
}

/** Pitch that drifts a few hundredths of a tone and a top that has worn off. */
export class Tape {
  amount = 0
  private lines: Line[]
  private low = [0, 0]
  constructor(private sampleRate: number) {
    this.lines = [0, 1].map(() => new Line(0.02, sampleRate))
  }

  process(channels: Float32Array[], from: number) {
    if (this.amount <= 0) return
    const corner = 13000 * 2 ** (-1.5 * this.amount)
    const k = 1 - Math.exp((-turn * corner) / this.sampleRate)
    const deep = this.amount
    channels.forEach((x, c) => {
      let low = this.low[c]
      for (let i = 0; i < x.length; i++) {
        const t = from + i / this.sampleRate
        const drift = 0.0011 * Math.sin(turn * 0.47 * t) + 0.00055 * Math.sin(turn * 1.13 * t + 1) + 0.000035 * Math.sin(turn * 6.3 * t)
        this.lines[c].write(x[i])
        low += k * (this.lines[c].read(0.003 + deep * drift) - low)
        x[i] = low
      }
      this.low[c] = Math.abs(low) < 1e-20 ? 0 : low
    })
  }
}
