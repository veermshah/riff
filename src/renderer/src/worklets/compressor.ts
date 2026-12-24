import { Compressor } from '@shared/dsp/compressor'

class RiffCompressor extends AudioWorkletProcessor {
  private comp = new Compressor(sampleRate)

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent<number>) => { this.comp.amount = e.data }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const input = inputs[0]
    const output = outputs[0]
    for (let c = 0; c < output.length; c++) {
      const from = input[c] ?? input[0]
      if (from) output[c].set(from)
    }
    this.comp.process(output)
    return true
  }
}
registerProcessor('riff-compressor', RiffCompressor)
