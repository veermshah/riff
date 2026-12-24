import * as Tone from 'tone'
import { FLAT, laneMix, partMix, type ChannelMix } from '@shared/mixer'
import type { Lane, Part, Project } from '@shared/project'
import { loadWorklet } from './worklets'

// The mixing desk: one channel per instrument and audio lane, shared effects,
// and the master. Live playback and exports both build this, so what you hear
// is what you get.

export const dbFromGain = (v: number) => (v <= 0.001 ? -Infinity : 20 * Math.log10(v))

export class Channel {
  readonly input: Tone.Gain
  private cut: Tone.BiquadFilter
  private low: Tone.BiquadFilter
  private mid: Tone.BiquadFilter
  private high: Tone.BiquadFilter
  private panner: Tone.Panner
  private fader: Tone.Volume
  private reverb: Tone.Gain
  private delay: Tone.Gain
  private meter: Tone.Meter | null = null
  private comp: AudioWorkletNode | null = null
  private compAmount = 0
  private gone = false
  /** Resolves once a compressor that was asked for is in place. */
  settled: Promise<void> = Promise.resolve()

  constructor(private board: Board) {
    this.input = new Tone.Gain(1)
    this.cut = new Tone.BiquadFilter({ type: 'highpass', frequency: 10, Q: 0.7 })
    this.low = new Tone.BiquadFilter({ type: 'lowshelf', frequency: 160 })
    this.mid = new Tone.BiquadFilter({ type: 'peaking', frequency: 1200, Q: 0.7 })
    this.high = new Tone.BiquadFilter({ type: 'highshelf', frequency: 6500 })
    // Two channels in, so the centre is full level for mono and stereo alike.
    this.panner = new Tone.Panner({ pan: 0, channelCount: 2 })
    this.fader = new Tone.Volume(-Infinity)
    this.reverb = new Tone.Gain(0)
    this.delay = new Tone.Gain(0)
    this.input.chain(this.cut, this.low, this.mid, this.high, this.panner, this.fader, board.master)
    this.fader.connect(this.reverb)
    this.fader.connect(this.delay)
    this.reverb.connect(board.reverb)
    this.delay.connect(board.delay)
  }

  set(mix: ChannelMix, volume: number, audible: boolean, ramp = 0.05) {
    this.cut.frequency.value = Math.max(10, mix.lowCut)
    this.low.gain.rampTo(mix.low, ramp)
    this.mid.gain.rampTo(mix.mid, ramp)
    this.high.gain.rampTo(mix.high, ramp)
    this.panner.pan.rampTo(mix.pan, ramp)
    this.reverb.gain.rampTo(mix.reverb, ramp)
    this.delay.gain.rampTo(mix.delay, ramp)
    const db = audible ? dbFromGain(volume) : -Infinity
    if (ramp) this.fader.volume.rampTo(db, ramp)
    else this.fader.volume.value = db
    if (mix.comp !== this.compAmount) {
      this.compAmount = mix.comp
      if (this.comp) this.comp.port.postMessage(mix.comp)
      else if (mix.comp > 0) this.settled = this.insertCompressor()
    }
  }

  private async insertCompressor() {
    try {
      await this.board.compressorReady()
    } catch {
      return // Without it the channel just isn't compressed.
    }
    if (this.gone || this.comp) return
    this.comp = this.input.context.createAudioWorkletNode('riff-compressor', { outputChannelCount: [2] }) as unknown as AudioWorkletNode
    this.comp.port.postMessage(this.compAmount)
    this.high.disconnect(this.panner)
    Tone.connect(this.high, this.comp as unknown as AudioNode)
    Tone.connect(this.comp as unknown as AudioNode, this.panner)
  }

  /** Level after the fader, 0..1. Only measured once somebody asks. */
  level(): number {
    if (!this.meter) {
      this.meter = new Tone.Meter({ smoothing: 0.7, normalRange: true })
      this.fader.connect(this.meter)
    }
    const v = this.meter.getValue()
    return typeof v === 'number' ? v : Math.max(...v)
  }

  dispose() {
    this.gone = true
    this.comp?.disconnect()
    for (const n of [this.input, this.cut, this.low, this.mid, this.high, this.panner, this.fader, this.reverb, this.delay, this.meter]) n?.dispose()
  }
}

export class Board {
  readonly master: Tone.Volume
  readonly reverb: Tone.Reverb
  readonly delay: Tone.FeedbackDelay
  private channels = new Map<string, Channel>()
  private extras: Tone.ToneAudioNode[]
  private context: Tone.BaseContext

  constructor() {
    this.context = Tone.getContext()
    this.master = new Tone.Volume(-4)
    const reverbReturn = new Tone.Volume(-12).connect(this.master)
    this.reverb = new Tone.Reverb({ decay: 3.5, wet: 1 })
    this.reverb.connect(reverbReturn)
    const soften = new Tone.BiquadFilter({ type: 'lowpass', frequency: 4500 })
    const delayReturn = new Tone.Volume(-8).connect(this.master)
    this.delay = new Tone.FeedbackDelay({ delayTime: 0.3, feedback: 0.32, wet: 1, maxDelay: 2 })
    this.delay.chain(soften, delayReturn)
    this.extras = [reverbReturn, soften, delayReturn]
  }

  /** Resolves once effects sound as they should; an export waits for it. */
  ready = () => Promise.all([this.reverb.ready, ...[...this.channels.values()].map((c) => c.settled)])
  compressorReady = () => loadWorklet(this.context, 'compressor')

  channel(id: string): Channel {
    let c = this.channels.get(id)
    if (!c) this.channels.set(id, (c = new Channel(this)))
    return c
  }

  drop(id: string) {
    this.channels.get(id)?.dispose()
    this.channels.delete(id)
  }

  has = (id: string) => this.channels.has(id)

  /** Set every channel from the song. `solo` empty means nothing is soloed. */
  sync(p: Project, solo: ReadonlySet<string>, ramp = 0.05) {
    // Echoes land on the dotted eighth.
    this.delay.delayTime.value = Math.min(1.9, 45 / p.bpm)
    for (const part of p.parts) this.channel(part.id).set(partMix(part), part.volume, audible(p, part, solo), ramp)
    for (const lane of p.lanes) this.channel(lane.id).set(laneMix(lane), lane.volume, audible(p, lane, solo), ramp)
    const live = new Set([...p.parts, ...p.lanes].map((x) => x.id))
    for (const id of [...this.channels.keys()]) if (!live.has(id) && !id.startsWith('~')) this.drop(id)
  }

  /** A channel outside the song, for trying out instruments. */
  scratch(id: string): Channel {
    const c = this.channel(`~${id}`)
    c.set({ ...FLAT, reverb: id === 'pad' ? 1 : 0 }, 0.8, true)
    return c
  }

  dispose() {
    for (const c of this.channels.values()) c.dispose()
    this.channels.clear()
    for (const n of [this.master, this.reverb, this.delay, ...this.extras]) n.dispose()
  }
}

export function audible(p: Project, x: Part | Lane, solo: ReadonlySet<string>): boolean {
  if (solo.size) return solo.has(x.id)
  return !x.muted && !(p.bandMuted && 'instrument' in x)
}
