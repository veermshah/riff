import { createContext, useContext } from 'react'
import type { Settings } from '@shared/ipc'
import type { Project } from '@shared/project'
import type { Control } from '../lib/audioJobs'
import type { AudioSettings } from './useAudioPrefs'
import type { Backing } from './useBacking'
import type { SongAsk } from './useComposer'
import type { Edit } from './useProject'
import type { Player } from './usePlayer'
import type { Recorder } from './useRecorder'
import type { Takes } from './useTakes'
import type { Vocals } from './useVocals'

export type Tab = 'write' | 'arrange' | 'record' | 'mix' | 'release'

/** The open song and everything that works on it, for any screen that needs it. */
export interface Studio {
  project: Project
  /** Newest version of the song, for work that finishes after more edits were made. */
  latest: React.RefObject<Project>
  edit: Edit
  history: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean }
  player: Player
  takes: Takes
  vocals: Vocals
  backing: Backing
  recorder: Recorder
  audio: AudioSettings
  settings: Settings
  composer: { busy: boolean; send: (prompt: string, ask?: SongAsk) => Promise<boolean> }
  /** Selected instrument or audio track. */
  selected: string | null
  setSelected: (id: string | null) => void
  tab: Tab
  setTab: (t: Tab) => void
  /** A short message at the bottom of the screen. */
  flash: (msg: string) => void
  /**
   * Run something slow with a label on screen; errors become messages. Resolve to a message to show, or nothing.
   * With `cancel` there is a way out: the job must listen to the signal it is given. `onProgress` shows a percentage.
   */
  work: (label: string, job: (control: Control) => Promise<string | null | void>, cancel?: boolean) => Promise<void>
  /** Label of the slow job in progress, or ''. */
  working: string
  /** Do something that needs an AI, asking to connect one first if necessary. */
  withAi: (run: () => void) => void
  openSettings: () => void
}

export const StudioContext = createContext<Studio | null>(null)

export function useStudio(): Studio {
  const s = useContext(StudioContext)
  if (!s) throw new Error('useStudio outside the app')
  return s
}
