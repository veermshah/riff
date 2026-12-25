// Hands the microphone to the page in blocks stamped with the audio clock, and
// passes the chosen input straight through so it can be listened to.

class RiffCapture extends AudioWorkletProcessor {
  private on = true
  private buf = new Float32Array(2048)
  private n = 0
  private first = 0
  /** Input of the interface to use; -1 mixes them all. */
  private channel = 0
  /** Samples of pure digital silence in a row, and how loud it was just before. */
  private zeros = 0
  private before = 0
  private last = 0

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent<'stop' | { channel: number }>) => {
      if (e.data === 'stop') this.on = false
      else this.channel = e.data.channel
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const input = inputs[0]
    const frames = outputs[0][0].length
    const out = outputs[0][0]
    if (input?.length) {
      if (this.channel >= 0) out.set(input[Math.min(this.channel, input.length - 1)])
      else for (let i = 0; i < frames; i++) {
        let v = 0
        for (const ch of input) v += ch[i]
        out[i] = v / input.length
      }
    }
    this.watch(out)
    if (this.n + frames > this.buf.length) this.flush()
    if (this.n === 0) this.first = currentFrame
    this.buf.set(out, this.n)
    this.n += frames
    if (!this.on) this.flush()
    return this.on
  }

  // A driver that can't keep up hands over blocks of exact zeros in the middle
  // of a sound. Real rooms, and noise gates, never cut in and out like that.
  private watch(x: Float32Array) {
    for (const v of x) {
      if (v === 0) {
        if (!this.zeros) this.before = Math.abs(this.last)
        this.zeros++
      } else {
        if (this.zeros >= 64 && this.zeros < sampleRate / 4 && this.before > 0.01 && Math.abs(v) > 0.01) this.port.postMessage({ gap: this.zeros })
        this.zeros = 0
      }
      this.last = v
    }
  }

  private flush() {
    if (!this.n) return
    this.port.postMessage({ frame: this.first, data: this.buf.slice(0, this.n) })
    this.n = 0
  }
}
registerProcessor('riff-capture', RiffCapture)
