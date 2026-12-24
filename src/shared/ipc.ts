import type { AiAuth } from './claude'
import type { DesktopApi } from './desktop'
import type { Song } from './song'
import type { LyricsRequest, LyricsResult } from './lyrics'
import type { PlanSongRequest, PlanSongResult } from './planSong'
import type { ReviewSongRequest, ReviewSongResult } from './review'
import type { AlignRequest, AlignResult } from './vocals/score'
import type { ComposeSongRequest, ComposeSongResult } from './songwriter'

export interface ChatTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface ComposeRequest {
  prompt: string
  /** The loop as it is now; Claude edits it rather than starting over. */
  song: Song
  /** Recent conversation, oldest first, for context. */
  history: ChatTurn[]
  /** Tracks the musician played by hand; Claude must leave them untouched. */
  lockedTrackIds?: string[]
}

export type ComposeResult =
  | { ok: true; song: Song; message: string }
  | { ok: false; error: string }

/** Every job the AI can do, with what it takes and gives back. */
export interface AiJobs {
  composeSong: [ComposeSongRequest, ComposeSongResult]
  writeLyrics: [LyricsRequest, LyricsResult]
  /** Notes to theme, hook and sections. */
  planSong: [PlanSongRequest, PlanSongResult]
  /** Measurements and lyrics to honest feedback with fixes. */
  reviewSong: [ReviewSongRequest, ReviewSongResult]
  /** Fit the lyrics to the Vocal melody, syllable by syllable, for the singing voice. */
  alignLyrics: [AlignRequest, AlignResult]
}
export type AiJob = keyof AiJobs

export interface AiProgress {
  job: AiJob
  /** Characters written so far. */
  chars: number
  /** What is being worked on, when there are steps. */
  stage?: string
}

export interface Settings {
  hasApiKey: boolean
  model: string
}

export type SettingsPatch = { apiKey?: string; model?: string }

export interface FileKind {
  /** For the save and open dialogs. */
  label: string
  ext: string[]
}

export interface PickedFile {
  name: string
  bytes: Uint8Array
}

export interface RiffApi {
  /** Run an AI job. Starting one that is already running replaces it. */
  ai<J extends AiJob>(job: J, req: AiJobs[J][0]): Promise<AiJobs[J][1]>
  cancelAi(job: AiJob): Promise<void>
  onAiProgress(cb: (p: AiProgress) => void): () => void
  getSettings(): Promise<Settings>
  updateSettings(patch: SettingsPatch): Promise<Settings>
  /** Ask where to save, then write. Null when the musician changed their mind. */
  saveFile(bytes: Uint8Array, name: string, kind: FileKind): Promise<string | null>
  openFile(kind: FileKind): Promise<PickedFile | null>
  /** Missing on the web, where these features explain that they need the desktop app. */
  desktop?: DesktopApi
}

export type { AiAuth }
