import type { AiTask } from './backing'

// What the page asks the desktop app to do about AI backing music.

/** Instruments ACE-Step can add around a voice. */
export const ADDABLE = ['drums', 'bass', 'guitar', 'keyboard', 'strings', 'synth', 'percussion', 'brass'] as const
export type Addable = (typeof ADDABLE)[number]

export interface BackingJob {
  id: string
  /** The musician's own computer, or the free demo on Hugging Face (new music from a description only). */
  where: 'computer' | 'huggingface'
  task: AiTask
  prompt: string
  bpm: number
  key: string
  /** Length of the music wanted, in seconds. */
  seconds: number
  /** 0..1: how closely to follow the song. */
  follow?: number
  /** Seconds into the audio sent along: the part to make again, or to add at the end. */
  range?: [from: number, to: number]
  instruments?: Addable[]
  seed: number
}

export type BackingProblem =
  | 'offline' | 'lost' | 'forgotten' | 'memory' | 'disk' | 'download' | 'busy' | 'slow' | 'locked' | 'bigger-model' | 'quota' | 'cancelled' | 'failed'

export type BackingResult =
  | { ok: true; audio: Uint8Array; engine: string; model: string; seed: number }
  | { ok: false; problem: BackingProblem; message: string }

export interface BackingProgress {
  id: string
  stage: 'sending' | 'waiting' | 'loading' | 'making' | 'fetching'
  /** 0..1, or null when there is no telling. */
  amount: number | null
}

export interface Computer {
  system: 'windows' | 'mac' | 'linux'
  /** Maker of the graphics card, as far as the system says. */
  graphics: 'nvidia' | 'amd' | 'intel' | 'apple' | 'unknown'
  /** Free space on the disk with the home folder, in GB. */
  freeGb: number | null
  /** Folder of an installed copy the musician pointed Riff at. */
  folder: string | null
}

export interface BackingStatus {
  running: boolean
  /** Riff started it and it isn't answering yet. */
  starting: boolean
  /** The music model is in memory; the first song after starting takes longer until it is. */
  loaded: boolean
  model: string
  /** The bigger model that can play around a voice: in use, on this computer, or still to be downloaded. */
  bigger: 'loaded' | 'here' | 'missing'
  address: string
  /** Riff started it, so Riff can stop it. */
  ours: boolean
  /** Why starting it, or reaching it, didn't work. */
  problem: string
  computer: Computer
  /** A Hugging Face key is stored. */
  signedIn: boolean
}

export interface Done {
  ok: boolean
  message: string
}

declare module './desktop' {
  interface DesktopCalls {
    'backing:status'(): BackingStatus
    /** Where ACE-Step answers. Anything but this computer asks the musician first. */
    'backing:address'(url: string): Done
    'backing:pickFolder'(): Done
    'backing:start'(): Done
    'backing:stop'(): void
    /** Load the bigger model, downloading it first if it isn't here. */
    'backing:bigger'(): Done
    'backing:make'(job: BackingJob, audio: Uint8Array | null): BackingResult
    'backing:cancel'(): void
    /** Store a Hugging Face key, or forget it with null. */
    'backing:signIn'(key: string | null): Done
  }
  interface DesktopEvents {
    'backing:progress': BackingProgress
  }
}
