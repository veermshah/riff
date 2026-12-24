import * as Tone from 'tone'
import { limiterDelay } from '@shared/dsp/limiter'
import { NO_POLISH, type Polish } from '@shared/dsp/polish'
import type { MasterMessage, MasterNews } from '../worklets/master'
import { loadWorklet } from './worklets'

/**
 * From the mix to the speakers: the same limiter an export goes through, with
 * a loudness meter. Until its code has loaded (or if it can't) the browser's
 * own limiter stands in; both look 6 ms ahead, so nothing shifts when they swap.
 */
export class Output {
  /** The song goes in here. */
  readonly song = new Tone.Gain(1)
  /** Clicks and reference tracks: heard as they are, but just as late as the song. */
  readonly direct = new Tone.Gain(1)
  /** Seconds between something being scheduled and leaving Riff. */
  readonly delay: number
  private stand: Tone.Limiter | null = new Tone.Limiter(-1).toDestination()
  private node: AudioWorkletNode | null = null
  private state: Required<MasterMessage> = { polish: NO_POLISH, ceiling: -1, song: 1 }
  private listeners = new Set<(n: MasterNews) => void>()
  private gone = false

  constructor(private context: Tone.BaseContext) {
    this.delay = limiterDelay(context.sampleRate) / context.sampleRate
    this.song.connect(this.stand!)
    this.direct.connect(this.stand!)
    void this.upgrade().catch(() => {})
  }

  private async upgrade() {
    await loadWorklet(this.context, 'master')
    if (this.gone) return
    this.node = this.context.createAudioWorkletNode('riff-master', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2] }) as unknown as AudioWorkletNode
    this.node.port.postMessage(this.state)
    this.node.port.onmessage = (e: MessageEvent<MasterNews>) => { for (const cb of this.listeners) cb(e.data) }
    this.song.disconnect()
    this.direct.disconnect()
    this.stand?.dispose()
    this.stand = null
    Tone.connect(this.song, this.node, 0, 0)
    Tone.connect(this.direct, this.node, 0, 1)
    Tone.connect(this.node, this.context.destination as unknown as Tone.InputNode)
  }

  /** Play the song the way an export will sound, or (null) as it is mixed. */
  polish(polish: Polish | null, ceiling = -1) {
    this.send({ polish: polish ?? NO_POLISH, ceiling: polish ? ceiling : -1 })
  }

  /** Level of the song itself, linear. */
  songLevel(song: number) {
    this.send({ song })
  }

  private send(m: MasterMessage) {
    Object.assign(this.state, m)
    this.node?.port.postMessage(m)
  }

  /** Called ten times a second with what was just heard. */
  onNews(cb: (n: MasterNews) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  dispose() {
    this.gone = true
    this.listeners.clear()
    this.node?.disconnect()
    this.stand?.dispose()
    this.song.dispose()
    this.direct.dispose()
  }
}
