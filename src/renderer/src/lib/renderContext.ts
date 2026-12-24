import * as Tone from 'tone'
import { cancelled, type Control } from './audioJobs'

/** Seconds of song handed to the browser at a time, and how far ahead of the sound that happens. */
const STEP = 0.1
const AHEAD = 0.2

/** Whether the browser can pause a render to be handed the next notes (Chrome, Edge and the desktop app). */
export const canPause = () => typeof OfflineAudioContext !== 'undefined' && typeof OfflineAudioContext.prototype.suspend === 'function'

/**
 * Renders faster than real time, but is handed the notes bit by bit, the way
 * live playback is. Everything finished can be thrown away as it goes, so a
 * long song doesn't pile up. (Tone's own offline context sets up every note of
 * the song before it starts, which takes minutes for a full arrangement.)
 */
export class RenderContext extends Tone.Context {
  private native: OfflineAudioContext

  constructor(private seconds: number, sampleRate: number) {
    const native = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate)
    super({ context: native as unknown as AudioContext, clockSource: 'offline', lookAhead: 0, updateInterval: STEP } as Partial<Tone.ContextOptions>)
    this.native = native
  }

  /** Tone warns about sounds started on a paused context, and this one is always paused when that happens. */
  get state(): AudioContextState {
    return 'running'
  }

  run({ signal, onProgress }: Control = {}): Promise<AudioBuffer> {
    const { native, seconds } = this
    this.lookAhead = AHEAD
    return new Promise((resolve, reject) => {
      let over = false
      const fail = (err: unknown) => {
        over = true
        reject(err)
      }
      const pause = (k: number) => {
        const at = k * STEP
        if (at >= seconds - 0.01) return
        void native.suspend(at).then(() => {
          if (signal?.aborted && !over) fail(cancelled())
          if (!over) {
            try {
              this.emit('tick')
              if (k % 20 === 0) onProgress?.(at / seconds)
              pause(k + 1)
            } catch (err) {
              fail(err)
            }
          }
          // Even when it is over: a render left paused would never be cleaned up.
          return native.resume()
        }).catch(fail)
      }
      this.emit('tick')
      pause(1)
      native.startRendering().then((buffer) => { if (!over) resolve(buffer) }, fail)
    })
  }
}
