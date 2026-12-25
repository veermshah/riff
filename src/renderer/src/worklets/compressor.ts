import { biquad, Filter } from '@shared/dsp/biquad'
import { Drive, Tape, Width } from '@shared/dsp/color'
import { Compressor } from '@shared/dsp/compressor'
import { DeEsser } from '@shared/dsp/deesser'
import { Gate } from '@shared/dsp/gate'

// The parts of a channel the browser has no good version of. Settings come with
// the node, so an export has them from its first sample, and as messages after that.

const copy = (inputs: Float32Array[][], output: Float32Array[]) => {
  const input = inputs[0]
  for (let c = 0; c < output.length; c++) {
    const from = input[c] ?? input[0]
    if (from) output[c].set(from)
  }
}

/** Noise gate, before the tone controls. */
class RiffGate extends AudioWorkletProcessor {
  private gate = new Gate(sampleRate)

  constructor(options: AudioWorkletNodeOptions) {
    super()
    this.gate.amount = options.processorOptions?.gate ?? 0
    this.port.onmessage = (e: MessageEvent<number>) => { this.gate.amount = e.data }
  }

  process(inputs: Float32Array[][], [output]: Float32Array[][]) {
    copy(inputs, output)
    this.gate.process(output)
    return true
  }
}
registerProcessor('riff-gate', RiffGate)

interface Dynamics { comp: number; deess: number; highCut: number; drive: number; width: number; tape: number }

/** Saturation, compressor, de-esser, high cut, tape and width, after the tone controls. */
class RiffCompressor extends AudioWorkletProcessor {
  private drive = new Drive(sampleRate)
  private comp = new Compressor(sampleRate)
  private deess = new DeEsser(sampleRate)
  private tape = new Tape(sampleRate)
  private width = new Width(sampleRate)
  private cut: Filter[][] = []
  private cutAt = 0

  constructor(options: AudioWorkletNodeOptions) {
    super()
    this.set(options.processorOptions as Dynamics)
    this.port.onmessage = (e: MessageEvent<Dynamics>) => this.set(e.data)
  }

  private set({ comp, deess, highCut, drive, width, tape }: Dynamics) {
    this.drive.amount = drive
    this.tape.amount = tape
    this.width.amount = width
    this.comp.amount = comp
    this.deess.amount = deess
    if (highCut === this.cutAt) return
    this.cutAt = highCut
    this.cut = highCut ? [0, 1].map(() => [0.54, 1.31].map((q) => new Filter(biquad('lowpass', highCut, sampleRate, { q })))) : []
  }

  process(inputs: Float32Array[][], [output]: Float32Array[][]) {
    copy(inputs, output)
    this.drive.process(output)
    this.comp.process(output)
    this.deess.process(output)
    this.cut.forEach((filters, c) => { if (output[c]) for (const f of filters) f.run(output[c]) })
    this.tape.process(output, currentTime)
    this.width.process(output, currentTime)
    return true
  }
}
registerProcessor('riff-compressor', RiffCompressor)
