import type { FileKind } from '@shared/ipc'
import type { StoredAudio } from './audio'
import { encodeWav } from './wav'

export type AudioFormat = 'wav16'

export const FORMATS: Record<AudioFormat, FileKind> = {
  wav16: { label: 'WAV audio', ext: ['wav'] }
}

/** A finished audio file. */
export async function encodeAudio(audio: StoredAudio, format: AudioFormat): Promise<Uint8Array> {
  switch (format) {
    case 'wav16': return encodeWav(audio.channels, audio.sampleRate)
  }
}
