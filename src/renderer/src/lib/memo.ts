import * as Tone from 'tone'
import { peak } from '@shared/dsp/level'
import { latencyKey, reportedLatency, type AudioPrefs } from './audioDevices'
import type { StoredAudio } from './audio'
import type { Engine } from './engine'
import { Mic } from './mic'
import { Tape } from './takeWriter'

// A quick recording for the notebook: an idea sung or said before it is gone.

export interface MemoRecording {
  audio: StoredAudio
  /** Set when it was recorded to a click and starts on the first beat. */
  bpm?: number
}

export class MemoRecorder {
  private mic = new Mic()
  private tape = new Tape()
  private from = 0
  private bpm?: number
  private engine: Engine | null = null
  /** Loudest sample since the meter last looked. */
  readonly level = { current: 0 }
  /** The microphone went away. */
  onLost: (() => void) | null = null

  /** Seconds recorded so far; negative during the count-in. */
  get seconds() {
    return this.from ? this.tape.end / this.mic.sampleRate - this.from : 0
  }

  /** Start listening. With a click, one bar is counted in and it keeps going underneath. */
  async start(prefs: AudioPrefs, click?: { engine: Engine; bpm: number; steps: number }) {
    this.mic.onChunk = (c) => {
      this.tape.add(c)
      this.level.current = Math.max(this.level.current, peak(c.data))
    }
    this.mic.onLost = () => this.onLost?.()
    await this.mic.open(prefs)
    if (!click) {
      this.from = Tone.getContext().currentTime
      return
    }
    this.engine = click.engine
    this.bpm = click.bpm
    // Only the click is wanted, not the song.
    click.engine.setMusicVolume(0)
    const first = await click.engine.play({ from: 0, countIn: 1, metronome: true, loop: [0, click.steps] })
    this.from = first + click.engine.delay + (prefs.latency[latencyKey(prefs)] ?? reportedLatency(this.mic.stream))
  }

  /** Stop and hand over what was heard; null when that was nothing. */
  stop(): MemoRecording | null {
    const { sampleRate } = this.mic
    const data = this.tape.slice(Math.round(this.from * sampleRate), this.tape.end)
    this.cancel()
    if (data.length < sampleRate * 0.3 || peak(data) < 0.004) return null
    return { audio: { sampleRate, channels: [data] }, ...(this.bpm ? { bpm: this.bpm } : {}) }
  }

  cancel() {
    this.mic.close()
    this.engine?.stop()
    this.engine?.setMusicVolume(1)
    this.engine = null
  }
}
