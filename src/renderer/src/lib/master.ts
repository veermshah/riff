import { measureLoudness, type Loudness } from '@shared/loudness'
import type { Project } from '@shared/project'
import type { StoredAudio } from './audio'
import { renderProject, type RenderOptions } from './render'

export interface Master {
  audio: StoredAudio
  loudness: Loudness
}

/** The finished song, ready for a file: every export and release goes through here. */
export async function renderMaster(song: Project, takes: ReadonlyMap<string, AudioBuffer>, opts: RenderOptions = {}): Promise<Master> {
  const audio = await renderProject(song, takes, opts)
  return { audio, loudness: measureLoudness(audio.channels, audio.sampleRate) }
}
