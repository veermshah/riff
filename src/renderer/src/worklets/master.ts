import { Limiter } from '@shared/dsp/limiter'
import { NO_POLISH, Polisher, type Polish } from '@shared/dsp/polish'
import { LoudnessMeter } from '@shared/loudness'

export interface MasterMessage {
  polish?: Polish
  ceiling?: number
  /** Level of the song itself, linear: 0 while a reference track is heard instead. */
  song?: number
}

/** What was heard in the last tenth of a second. */
export interface MasterNews {
  /** Loudness, as power (see LoudnessMeter). */
  power: number
  /** Highest sample going into the limiter and coming out of it, linear. */
  top: number
  out: number
  /** Deepest cut the limiter made, dB. */
  cut: number
}

// Last stop before the speakers. The song (first input) can be polished the way
// an export will be; clicks and reference tracks (second input) go straight to
// the limiter, so everything comes out equally late.
class RiffMaster extends AudioWorkletProcessor {
  private polisher = new Polisher(sampleRate)
  private limiter = new Limiter(sampleRate)
  private meter = new LoudnessMeter(sampleRate)
  private song = 1
  private songNow = 1
  private top = 0
  private out = 0

  constructor() {
    super()
    this.polisher.set(NO_POLISH, true)
    this.port.onmessage = (e: MessageEvent<MasterMessage>) => {
      const { polish, ceiling, song } = e.data
      if (polish) this.polisher.set(polish)
      if (ceiling !== undefined) this.limiter.set(ceiling)
      if (song !== undefined) this.song = song
    }
  }

  process([music, extra]: Float32Array[][], [out]: Float32Array[][]) {
    for (let c = 0; c < out.length; c++) {
      const from = music[c] ?? music[0]
      if (from) out[c].set(from)
      else out[c].fill(0)
    }
    this.polisher.process(out)
    const n = out[0].length
    if (this.songNow !== 1 || this.song !== 1) {
      for (let i = 0; i < n; i++) {
        this.songNow += (this.song - this.songNow) * 0.002
        for (let c = 0; c < out.length; c++) out[c][i] *= this.songNow
      }
      if (Math.abs(this.song - this.songNow) < 1e-4) this.songNow = this.song
    }
    for (let c = 0; c < out.length; c++) {
      const from = extra[c] ?? extra[0]
      for (let i = 0; i < n; i++) {
        if (from) out[c][i] += from[i]
        const v = Math.abs(out[c][i])
        if (v > this.top) this.top = v
      }
    }
    this.limiter.process(out)
    for (const x of out) for (let i = 0; i < n; i++) if (Math.abs(x[i]) > this.out) this.out = Math.abs(x[i])
    this.meter.push(out)
    if (this.meter.steps.length) {
      this.port.postMessage({ power: this.meter.steps[0], top: this.top, out: this.out, cut: this.limiter.deepest } satisfies MasterNews)
      this.meter.steps.length = 0
      this.top = this.out = this.limiter.deepest = 0
    }
    return true
  }
}
registerProcessor('riff-master', RiffMaster)
