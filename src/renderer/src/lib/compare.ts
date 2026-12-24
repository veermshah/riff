import { toBuffer, type StoredAudio } from './audio'
import { nativeContext } from './audioDevices'

// Plays a take as it was sung and as it is tuned, side by side: both run all
// the time and only one is let through, so switching is instant and in place.

export type Side = 'tuned' | 'sung'
const FADE = 0.015

/** Louder nearly always sounds better, so both sides play at the same level. */
function power(a: StoredAudio): number {
  let s = 0
  for (const v of a.channels[0]) s += v * v
  return s
}

export class Compare {
  private raw: StoredAudio | null = null
  private buffers: Partial<Record<Side, AudioBuffer>> = {}
  private match = 1
  private live: { side: Side; src: AudioBufferSourceNode; gain: GainNode }[] = []
  private side: Side = 'tuned'
  /** Audio-clock time that second 0 of the take falls on while playing. */
  private zero = 0
  private from = 0
  private volume = 1
  playing = false
  onEnd: (() => void) | null = null

  setSung(raw: StoredAudio) {
    this.raw = raw
    this.buffers.sung = toBuffer(raw)
  }

  /** New tuned sound; if it is playing, it carries on from the same place. */
  setTuned(audio: StoredAudio) {
    this.buffers.tuned = toBuffer(audio)
    const p = power(audio)
    this.match = this.raw && p > 0 ? Math.min(2, Math.max(0.5, Math.sqrt(power(this.raw) / p))) : 1
    if (!this.playing) return
    const old = this.live.filter((x) => x.side === 'tuned')
    this.live = this.live.filter((x) => x.side !== 'tuned')
    const now = nativeContext().currentTime + 0.01
    for (const o of old) this.fadeOut(o, now)
    this.start('tuned', now, now - this.zero, true)
  }

  get ready() {
    return !!this.buffers.sung && !!this.buffers.tuned
  }

  /** Seconds into the take being heard now, or -1. */
  position(): number {
    if (!this.playing) return -1
    return Math.max(this.from, nativeContext().currentTime - this.zero)
  }

  /** Play from a moment in the take, optionally at an exact time on the audio clock. */
  play(from: number, volume: number, when = nativeContext().currentTime + 0.03) {
    this.stop()
    this.volume = volume
    this.from = from
    this.zero = when - from
    this.playing = true
    this.start('sung', when, from)
    this.start('tuned', when, from)
    const main = this.live[0]
    if (main) main.src.onended = () => { if (this.playing && this.live.includes(main)) { this.stop(); this.onEnd?.() } }
  }

  private level(side: Side) {
    return side === this.side ? this.volume * (side === 'tuned' ? this.match : 1) : 0
  }

  private start(side: Side, when: number, offset: number, ease = false) {
    const buffer = this.buffers[side]
    if (!buffer || offset >= buffer.duration) return
    const ctx = nativeContext()
    const src = ctx.createBufferSource()
    src.buffer = buffer
    const gain = ctx.createGain()
    gain.gain.value = ease ? 0 : this.level(side)
    if (ease) gain.gain.setTargetAtTime(this.level(side), when, FADE / 3)
    src.connect(gain).connect(ctx.destination)
    src.start(when, Math.max(0, offset))
    this.live.push({ side, src, gain })
  }

  private fadeOut({ src, gain }: { src: AudioBufferSourceNode; gain: GainNode }, now: number) {
    src.onended = null
    gain.gain.setTargetAtTime(0, now, FADE / 3)
    src.stop(now + FADE * 3)
  }

  setSide(side: Side) {
    this.side = side
    const now = nativeContext().currentTime
    for (const x of this.live) x.gain.gain.setTargetAtTime(this.level(x.side), now, FADE / 3)
  }

  stop() {
    const now = nativeContext().currentTime
    for (const x of this.live) this.fadeOut(x, now)
    this.live = []
    this.playing = false
  }
}
