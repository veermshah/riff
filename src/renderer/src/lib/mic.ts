import * as Tone from 'tone'
import type { AudioPrefs } from './audioDevices'
import { loadWorklet } from './worklets'

// The microphone, sample-accurate on the same clock as the music, so a take
// lines up with the beat it was sung to.

export interface Chunk {
  /** Audio-clock frame of the first sample. */
  frame: number
  data: Float32Array
}

const PROBLEMS: Record<string, string> = {
  NotAllowedError: 'Riff is not allowed to use the microphone. Allow it in your browser or system privacy settings, then try again.',
  NotFoundError: 'No microphone found. Plug one in and try again.',
  NotReadableError: 'Another app is holding the microphone. Close it and try again.',
  OverconstrainedError: 'That microphone is not connected any more. Pick another one in Audio setup.'
}

/** Thrown when the microphone was closed, or opened again, before it was ready. */
export class MicMovedOn extends Error {}

export class Mic {
  stream: MediaStream | null = null
  /** Counts opens and closes, so one that takes a while can tell it is out of date. */
  private turn = 0
  private opening = false
  private source: AudioNode | null = null
  private node: AudioWorkletNode | null = null
  private monitor: GainNode | null = null
  private keep: GainNode | null = null
  /** Every block as it arrives. */
  onChunk: ((c: Chunk) => void) | null = null
  /** Sound went missing on the way in. */
  onGap: (() => void) | null = null
  /** The device was unplugged or taken away. */
  onLost: (() => void) | null = null
  /** How many inputs the device offers. */
  channels = 1

  get sampleRate() {
    return Tone.getContext().sampleRate
  }

  get isOpen() {
    return !!this.keep
  }

  /** Open, or on its way there. */
  get active() {
    return this.opening || this.isOpen
  }

  async open(p: AudioPrefs) {
    this.close()
    const turn = this.turn
    this.opening = true
    try {
      await this.openAs(turn, p)
    } finally {
      if (turn === this.turn) this.opening = false
    }
  }

  private async openAs(turn: number, p: AudioPrefs) {
    let stream: MediaStream
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot record audio. Try Chrome, Edge or Safari over https.')
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(p.input ? { deviceId: { exact: p.input } } : {}),
          // Everything here colours the voice. Only speakers make echo removal worth it.
          echoCancellation: p.listening === 'speakers',
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 2 }
        }
      })
    } catch (err) {
      if (turn !== this.turn) throw new MicMovedOn()
      throw new Error(PROBLEMS[(err as { name?: string }).name ?? ''] ?? 'Could not open the microphone.')
    }
    try {
      await Tone.start()
      await loadWorklet(Tone.getContext(), 'capture')
      if (turn !== this.turn) throw new MicMovedOn()
      this.connect(stream, p)
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop())
      if (turn === this.turn) this.close()
      throw err
    }
  }

  private connect(stream: MediaStream, p: AudioPrefs) {
    const ctx = Tone.getContext()
    this.stream = stream
    const track = stream.getAudioTracks()[0]
    this.channels = track.getSettings().channelCount ?? 1
    track.addEventListener('ended', () => { if (this.stream === stream) this.onLost?.() })
    this.source = ctx.createMediaStreamSource(stream)
    this.node = ctx.createAudioWorkletNode('riff-capture', { outputChannelCount: [1], channelInterpretation: 'discrete' }) as unknown as AudioWorkletNode
    this.node.port.postMessage({ channel: p.channel })
    this.node.port.onmessage = (e: MessageEvent<Chunk | { gap: number }>) => {
      if ('gap' in e.data) this.onGap?.()
      else this.onChunk?.(e.data)
    }
    this.monitor = ctx.createGain()
    this.monitor.gain.value = 0
    // A silent path to the speakers keeps the worklet running when monitoring is off.
    this.keep = ctx.createGain()
    this.keep.gain.value = 0
    this.source.connect(this.node)
    this.node.connect(this.monitor)
    this.node.connect(this.keep)
    this.monitor.connect(ctx.rawContext.destination as unknown as AudioNode)
    this.keep.connect(ctx.rawContext.destination as unknown as AudioNode)
  }

  setChannel(channel: number) {
    this.node?.port.postMessage({ channel })
  }

  /** Hear yourself, 0..1. */
  setMonitor(volume: number) {
    this.monitor?.gain.setTargetAtTime(volume, Tone.getContext().currentTime, 0.01)
  }

  close() {
    this.turn++
    this.opening = false
    this.node?.port.postMessage('stop')
    for (const n of [this.source, this.node, this.monitor, this.keep]) n?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = this.source = this.node = this.monitor = this.keep = null
  }
}
