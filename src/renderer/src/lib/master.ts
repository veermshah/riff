import type { Loudness } from '@shared/loudness'
import type { MasterReport } from '@shared/master'
import type { Project } from '@shared/project'
import type { StoredAudio } from './audio'
import { audioJob } from './audioJobs'
import { FILE_RATE, renderMix, type RenderOptions } from './render'

export interface MasterOptions extends RenderOptions {
  /** Leave the mix as it is, only turned down if it wouldn't fit in a file. */
  unmastered?: boolean
}

export interface Master {
  audio: StoredAudio
  loudness: Loudness
  /** What mastering did; null when it was left out. */
  report: MasterReport | null
  /** How far an unmastered mix had to be turned down to fit in a file, dB. */
  turnedDown: number
}

/** The finished song, ready for a file: every export and release goes through here. */
export async function renderMaster(song: Project, takes: ReadonlyMap<string, AudioBuffer>, opts: MasterOptions = {}): Promise<Master> {
  const { onProgress = () => {}, signal } = opts
  const mix = await renderMix(song, takes, { ...opts, onProgress: (d) => onProgress(d * 0.6) })
  const to = opts.sampleRate ?? FILE_RATE
  const { channels, ...rest } = await audioJob('finish', { channels: mix.channels, from: mix.sampleRate, to, settings: opts.unmastered ? null : song.master }, true, {
    signal, onProgress: (d) => onProgress(0.6 + d * 0.4)
  })
  return { audio: { sampleRate: to, channels }, ...rest }
}
