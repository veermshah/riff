import * as Tone from 'tone'
import { roomImpulse } from '@shared/dsp/reverb'
import { FLAT, laneMix, partMix, type ChannelMix } from '@shared/mixer'
import type { Lane, Part, Project } from '@shared/project'
import { toBuffer } from './audio'
import { loadWorklet } from './worklets'

// The mixing desk: one channel per instrument and audio lane, shared effects,
// and the master. Live playback and exports both build this, so what you hear
// is what you get.

const rooms = new Map<number, AudioBuffer>()
function roomBuffer(sampleRate: number): AudioBuffer {
  let room = rooms.get(sampleRate)
  if (!room) rooms.set(sampleRate, (room = toBuffer({ sampleRate, channels: roomImpulse(sampleRate) })))
  return room
}

export const dbFromGain = (v: number) => (v <= 0.001 ? -Infinity : 20 * Math.log10(v))

/**
 * A processor of our own between two nodes. It is only put in once it is
 * needed, so channels left alone cost nothing.
 */
class Insert {
  private node: AudioWorkletNode | null = null
  private asked = false
  private gone = false
  private latest: unknown
  settled: Promise<void> = Promise.resolve()

  constructor(private name: string, private from: Tone.ToneAudioNode, private to: Tone.ToneAudioNode) {}

  set(needed: boolean, message: unknown, options: object) {
    if (JSON.stringify(message) === JSON.stringify(this.latest)) return
    this.latest = message
    if (this.node) this.node.port.postMessage(message)
    else if (needed && !this.asked) {
      this.asked = true
      this.settled = this.insert(options)
    }
  }

  private async insert(processorOptions: object) {
    try {
      await loadWorklet(this.from.context, 'compressor')
    } catch {
      return // Without it the channel just goes without.
    }
    if (this.gone) return
    this.node = this.from.context.createAudioWorkletNode(this.name, { outputChannelCount: [2], processorOptions }) as unknown as AudioWorkletNode
    // It may have been turned while the code was loading.
    this.node.port.postMessage(this.latest)
    this.from.disconnect(this.to)
    Tone.connect(this.from, this.node)
    Tone.connect(this.node, this.to)
  }

  dispose() {
    this.gone = true
    this.node?.disconnect()
  }
}

export class Channel {
  readonly input: Tone.Gain
  private cut: Tone.BiquadFilter
  private low: Tone.BiquadFilter
  private mid: Tone.BiquadFilter
  private high: Tone.BiquadFilter
  /** Steps back under the kick. */
  private pump: Tone.Gain
  private depth = 0
  private panner: Tone.Panner
  private fader: Tone.Volume
  private reverb: Tone.Gain
  private delay: Tone.Gain
  private meter: Tone.Analyser | null = null
  private gate: Insert
  private dynamics: Insert

  constructor(board: Board) {
    this.input = new Tone.Gain(1)
    // Always two channels. Filters start afresh whenever that number changes,
    // so a stereo hi-hat ending would put a click in the kick under it.
    this.input.channelCount = 2
    this.input.channelCountMode = 'explicit'
    this.cut = new Tone.BiquadFilter({ type: 'highpass', frequency: 10, Q: 0.7 })
    this.low = new Tone.BiquadFilter({ type: 'lowshelf', frequency: 160 })
    this.mid = new Tone.BiquadFilter({ type: 'peaking', frequency: 1200, Q: 0.7 })
    this.high = new Tone.BiquadFilter({ type: 'highshelf', frequency: 6500 })
    this.pump = new Tone.Gain(1)
    // Two channels in, so the centre is full level for mono and stereo alike.
    this.panner = new Tone.Panner({ pan: 0, channelCount: 2 })
    this.fader = new Tone.Volume(-Infinity)
    this.reverb = new Tone.Gain(0)
    this.delay = new Tone.Gain(0)
    this.input.chain(this.cut, this.low, this.mid, this.high, this.pump, this.panner, this.fader, board.master)
    this.fader.connect(this.reverb)
    this.fader.connect(this.delay)
    this.reverb.connect(board.reverb)
    this.delay.connect(board.delay)
    this.gate = new Insert('riff-gate', this.cut, this.low)
    this.dynamics = new Insert('riff-compressor', this.high, this.pump)
  }

  /** Resolves once everything that was asked for is in place. */
  settled = () => Promise.all([this.gate.settled, this.dynamics.settled])

  set(mix: ChannelMix, volume: number, audible: boolean, ramp = 0.05) {
    const boost = 10 ** (mix.gain / 20)
    if (ramp) this.input.gain.rampTo(boost, ramp)
    else this.input.gain.value = boost
    this.cut.frequency.value = Math.max(10, mix.lowCut)
    // In a straight line: rampTo multiplies its way there because these are decibels,
    // and there is no multiplying from above zero to below it.
    this.low.gain.linearRampTo(mix.low, ramp)
    this.mid.gain.linearRampTo(mix.mid, ramp)
    this.high.gain.linearRampTo(mix.high, ramp)
    this.panner.pan.rampTo(mix.pan, ramp)
    this.reverb.gain.rampTo(mix.reverb, ramp)
    this.delay.gain.rampTo(mix.delay, ramp)
    const db = audible ? dbFromGain(volume) : -Infinity
    if (ramp) this.fader.volume.rampTo(db, ramp)
    else this.fader.volume.value = db
    this.gate.set(mix.gate > 0, mix.gate, { gate: mix.gate })
    const dynamics = { comp: mix.comp, deess: mix.deess, highCut: mix.highCut >= 500 ? mix.highCut : 0, drive: mix.drive, width: mix.width, tape: mix.tape }
    this.dynamics.set(Object.values(dynamics).some((v) => v > 0), dynamics, dynamics)
    this.depth = mix.duck
  }

  /** The kick hits at `time`: make room for it, and come back by the next beat. `beat` in seconds. */
  duck(time: number, beat: number) {
    if (!this.depth) return
    this.pump.gain.setTargetAtTime(1 - 0.85 * this.depth, time, 0.004)
    this.pump.gain.setTargetAtTime(1, time + 0.045, Math.min(0.14, beat * 0.2))
  }

  /** Forget kicks that were lined up but won't be heard. */
  unduck() {
    if (!this.depth) return
    this.pump.gain.cancelScheduledValues(this.pump.context.immediate())
    this.pump.gain.setTargetAtTime(1, this.pump.context.immediate(), 0.01)
  }

  /** Highest level after the fader just now, linear. Only measured once somebody asks. */
  level(): number {
    if (!this.meter) {
      this.meter = new Tone.Analyser('waveform', 2048)
      this.fader.connect(this.meter)
    }
    let top = 0
    for (const v of this.meter.getValue() as Float32Array) if (Math.abs(v) > top) top = Math.abs(v)
    return top
  }

  dispose() {
    this.gate.dispose()
    this.dynamics.dispose()
    for (const n of [this.input, this.cut, this.low, this.mid, this.high, this.pump, this.panner, this.fader, this.reverb, this.delay, this.meter]) n?.dispose()
  }
}

export class Board {
  readonly master: Tone.Volume
  readonly reverb: Tone.Convolver
  readonly delay: Tone.FeedbackDelay
  private channels = new Map<string, Channel>()
  private extras: Tone.ToneAudioNode[]

  constructor() {
    this.master = new Tone.Volume(-4)
    const reverbReturn = new Tone.Volume(-12).connect(this.master)
    this.reverb = new Tone.Convolver(roomBuffer(Tone.getContext().sampleRate))
    this.reverb.connect(reverbReturn)
    const soften = new Tone.BiquadFilter({ type: 'lowpass', frequency: 4500 })
    const delayReturn = new Tone.Volume(-8).connect(this.master)
    this.delay = new Tone.FeedbackDelay({ delayTime: 0.3, feedback: 0.32, wet: 1, maxDelay: 2 })
    this.delay.chain(soften, delayReturn)
    this.extras = [reverbReturn, soften, delayReturn]
  }

  /** Resolves once effects sound as they should; an export waits for it. */
  ready = () => Promise.all([...this.channels.values()].map((c) => c.settled()))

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

  /** The kick hits: whatever should step back for it does. */
  duck(time: number, beat: number) {
    for (const c of this.channels.values()) c.duck(time, beat)
  }

  unduck() {
    for (const c of this.channels.values()) c.unduck()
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
