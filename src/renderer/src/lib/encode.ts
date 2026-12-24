import type { FileKind } from '@shared/ipc'
import type { StoredAudio } from './audio'
import { audioJob, type Control, type FileTags } from './audioJobs'

export type AudioFormat = 'wav16' | 'wav24' | 'flac16' | 'flac' | 'mp3'

export const FORMATS: Record<AudioFormat, FileKind> = {
  wav16: { label: 'WAV audio (16-bit)', ext: ['wav'] },
  wav24: { label: 'WAV audio (24-bit)', ext: ['wav'] },
  flac16: { label: 'FLAC audio (16-bit)', ext: ['flac'] },
  flac: { label: 'FLAC audio', ext: ['flac'] },
  mp3: { label: 'MP3 audio', ext: ['mp3'] }
}

export interface EncodeOptions extends Control {
  /** Written into FLAC and MP3 files. */
  tags?: FileTags
  /** The samples aren't needed afterwards, so they needn't be copied. */
  last?: boolean
}

/** A finished audio file. */
export async function encodeAudio(audio: StoredAudio, format: AudioFormat, { tags = {}, last = false, ...control }: EncodeOptions = {}): Promise<Uint8Array> {
  if (format !== 'mp3') return audioJob('encode', { ...audio, format, tags }, last, control)
  if ([44100, 48000, 32000].includes(audio.sampleRate)) return audioJob('mp3', { ...audio, tags }, last, control)
  const channels = await audioJob('resample', { channels: audio.channels, from: audio.sampleRate, to: 44100 }, last, control)
  return audioJob('mp3', { channels, sampleRate: 44100, tags }, true, control)
}
