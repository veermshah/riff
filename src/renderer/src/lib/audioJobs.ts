import type { Balance } from '@shared/dsp/balance'
import type { Loudness } from '@shared/loudness'
import type { MasterReport, MasterSettings } from '@shared/master'

// Slow work on whole songs, kept off the page so nothing freezes. Every job
// gets its own worker: cancelling just stops it, and its memory goes with it.

export interface Control {
  signal?: AbortSignal
  /** 0..1 */
  onProgress?: (done: number) => void
}

export interface FileTags {
  title?: string
  artist?: string
}

export interface AudioJobs {
  resample: [{ channels: Float32Array[]; from: number; to: number }, Float32Array[]]
  /** Bring a rendered mix to its final sample rate, and to release level when there are `settings`. */
  finish: [{ channels: Float32Array[]; from: number; to: number; settings: MasterSettings | null }, Finished]
  measure: [{ channels: Float32Array[]; sampleRate: number }, Measured]
  encode: [{ channels: Float32Array[]; sampleRate: number; format: 'wav16' | 'wav24' | 'flac16' | 'flac'; tags: FileTags }, Uint8Array]
  mp3: [{ channels: Float32Array[]; sampleRate: number; tags: FileTags }, Uint8Array]
}

export interface Finished {
  channels: Float32Array[]
  loudness: Loudness
  report: MasterReport | null
  /** How far an unmastered mix had to be turned down to fit in a file, dB. */
  turnedDown: number
}

export interface Measured {
  loudness: Loudness
  balance: Balance
  /** Short-term loudness, every tenth of a second. */
  shortTerm: number[]
}

export type WorkerNote = { progress: number } | { result: unknown } | { error: string }

export const cancelled = () => new DOMException('Cancelled.', 'AbortError')
export const isCancelled = (err: unknown) => err instanceof DOMException && err.name === 'AbortError'

/** `give` hands the samples over instead of copying them; the caller can't use them afterwards. */
export function audioJob<K extends keyof AudioJobs>(name: K, input: AudioJobs[K][0], give: boolean, { signal, onProgress }: Control = {}): Promise<AudioJobs[K][1]> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled())
    // The MP3 encoder is big, so it is only fetched for MP3s.
    const worker = name === 'mp3'
      ? new Worker(new URL('./mp3Worker.ts', import.meta.url), { type: 'module' })
      : new Worker(new URL('./audioWorker.ts', import.meta.url), { type: 'module' })
    const end = () => {
      worker.terminate()
      signal?.removeEventListener('abort', stop)
    }
    const stop = () => { end(); reject(cancelled()) }
    signal?.addEventListener('abort', stop)
    worker.onmessage = (e: MessageEvent<WorkerNote>) => {
      if ('progress' in e.data) return onProgress?.(e.data.progress)
      end()
      if ('error' in e.data) reject(new Error(e.data.error))
      else resolve(e.data.result as AudioJobs[K][1])
    }
    worker.onerror = (e) => {
      e.preventDefault()
      end()
      reject(new Error('Working on the audio failed. If the song is very long, close other tabs and apps to free memory, then try again.'))
    }
    worker.postMessage({ name, input }, give ? input.channels.map((c) => c.buffer) : [])
  })
}
