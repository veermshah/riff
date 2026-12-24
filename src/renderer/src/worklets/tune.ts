import { LiveTuner, type LiveMelody, type LiveTune } from '@shared/vocals/live'

// Tunes what the singer hears. The recording is taken before this point, so
// it never contains any of it.

export type TuneMessage = { tune: LiveTune } | { melody: LiveMelody | null } | 'stop'

class RiffTune extends AudioWorkletProcessor {
  private tuner = new LiveTuner(sampleRate)
  private on = true
  private blocks = 0

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent<TuneMessage>) => {
      if (e.data === 'stop') this.on = false
      else if ('tune' in e.data) this.tuner.set(e.data.tune)
      else this.tuner.setMelody(e.data.melody)
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const input = inputs[0]?.[0]
    if (input) this.tuner.process(input, outputs[0][0], currentFrame)
    // How late the tuning makes the voice, a few times a second.
    if (++this.blocks % 128 === 0) this.port.postMessage(this.tuner.added)
    return this.on
  }
}
registerProcessor('riff-tune', RiffTune)
