import * as Tone from 'tone'
import type { Clip } from '@shared/project'

/** Audio as stored by the app: one or two channels of the same length. */
export interface StoredAudio {
  sampleRate: number
  channels: Float32Array[]
}

export const audioSeconds = (a: StoredAudio) => (a.channels[0]?.length ?? 0) / a.sampleRate

export function toBuffer(audio: StoredAudio): AudioBuffer {
  const buf = new AudioBuffer({ numberOfChannels: audio.channels.length || 1, length: Math.max(1, audio.channels[0]?.length ?? 0), sampleRate: audio.sampleRate })
  audio.channels.forEach((c, i) => buf.copyToChannel(c as Float32Array<ArrayBuffer>, i))
  return buf
}

/** Loudest sample in every hundredth of a second, for drawing waveforms. */
export const PEAKS_PER_SECOND = 100

export function peaksOf(a: StoredAudio): Float32Array {
  const per = a.sampleRate / PEAKS_PER_SECOND
  const out = new Float32Array(Math.ceil(audioSeconds(a) * PEAKS_PER_SECOND))
  for (const ch of a.channels) {
    for (let i = 0; i < out.length; i++) {
      const to = Math.min(ch.length, Math.round((i + 1) * per))
      for (let j = Math.round(i * per); j < to; j++) if (Math.abs(ch[j]) > out[i]) out[i] = Math.abs(ch[j])
    }
  }
  return out
}

export function fromBuffer(buf: AudioBuffer): StoredAudio {
  return { sampleRate: buf.sampleRate, channels: Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => new Float32Array(buf.getChannelData(c))) }
}

/** Neighbouring clips overlap by this much so a cut between takes never clicks. */
export const CROSSFADE = 0.012

/** Play part of a clip's take into `out`. */
export function playClip(buffer: AudioBuffer, clip: Clip, out: Tone.ToneAudioNode, time: number, offset: number, length: number): Tone.ToneBufferSource | null {
  if (offset >= buffer.duration) return null
  // Bound to the output's context: while an export renders, Tone's global context is the live one again.
  const src = new Tone.ToneBufferSource({ url: buffer, context: out.context }).connect(out)
  // Ring a moment past the cut when the take has more, so it overlaps the next clip.
  const cutsHere = offset + length >= clip.offset + clip.length - 1e-6
  const tail = cutsHere ? CROSSFADE : 0
  const audible = Math.min(length + tail, buffer.duration - offset)
  src.fadeIn = offset > 0.001 ? CROSSFADE : 0
  src.fadeOut = Math.min(CROSSFADE, audible / 2)
  src.start(time, offset, audible)
  return src
}
