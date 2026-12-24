// Heavy vocal processing off the main thread so playback never stutters.
import type { TakeEdits } from '@shared/vocals/edits'
import type { VoicePart } from '@shared/vocals/parts'
import { ANALYSIS_VERSION, analyse, autotune, leavesAlone, type Analysis, type TuneContext } from '@shared/vocals/tune'
import { renderSinging, VOICE_PRESETS, type SungNote } from '@shared/vocals/sing'
import { makeVoice } from '@shared/vocals/voices'
import type { TuneSettings, VoiceId } from '@shared/song'

/** What to make out of a take. Without `ctx` it is only measured. */
export interface TuneOrder {
  /** Id of the recording. */
  take: string
  ctx?: Omit<TuneContext, 'sampleRate'>
  tune?: TuneSettings
  edits?: TakeEdits
  /** A double or harmony instead of the lead itself. */
  part?: VoicePart
}

export type VocalJob =
  /** The recording comes along only when the worker says it doesn't have it any more. */
  | ({ id: number; type: 'tune'; sound?: { samples: Float32Array; sampleRate: number; analysis: Analysis | null } } & TuneOrder)
  | { id: number; type: 'sing'; notes: SungNote[]; sampleRate: number; voice: VoiceId }

export type VocalReply =
  | { id: number; progress: number }
  | { id: number; need: true }
  | { id: number; ok: true; data?: Float32Array; sampleRate?: number; analysis?: Analysis; fresh?: boolean }
  | { id: number; ok: false; error: string }

const say = (m: VocalReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer)

/** The takes worked on last, so moving a slider doesn't send megabytes back and forth. */
const known = new Map<string, { samples: Float32Array; sampleRate: number; analysis: Analysis | null }>()
const KEEP = 3

function tune(job: Extract<VocalJob, { type: 'tune' }>) {
  const sound = job.sound ?? known.get(job.take)
  if (!sound) return say({ id: job.id, need: true })
  known.delete(job.take)
  known.set(job.take, sound)
  while (known.size > KEEP) known.delete(known.keys().next().value!)

  let told = 0
  const progress = (from: number, to: number) => (d: number) => {
    if (performance.now() - told < 120) return
    told = performance.now()
    say({ id: job.id, progress: from + (to - from) * d })
  }
  const { samples, sampleRate } = sound
  if (job.tune && !job.part && leavesAlone(job.tune, job.edits)) {
    const data = new Float32Array(samples)
    return say({ id: job.id, ok: true, data, sampleRate }, [data.buffer])
  }
  const usable = sound.analysis?.version === ANALYSIS_VERSION && sound.analysis.length === samples.length
  if (!usable) sound.analysis = analyse(samples, sampleRate, progress(0, job.ctx ? 0.7 : 1))
  const analysis = sound.analysis!
  const done: Extract<VocalReply, { ok: true }> = { id: job.id, ok: true, ...(!usable || !job.ctx ? { analysis, fresh: !usable } : {}) }
  if (!job.ctx || !job.tune) return say(done)
  const ctx = { ...job.ctx, sampleRate }
  const out = job.part
    ? makeVoice(samples, ctx, job.tune, job.edits, job.part, job.take, analysis, progress(usable ? 0 : 0.7, 1))
    : autotune(samples, ctx, job.tune, job.edits, analysis, progress(usable ? 0 : 0.7, 1))
  // A take left untouched comes back as the same array; copy so both sides keep theirs.
  const data = out === samples ? new Float32Array(out) : out
  say({ ...done, data, sampleRate }, [data.buffer])
}

self.onmessage = (e: MessageEvent<VocalJob>) => {
  const job = e.data
  try {
    if (job.type === 'tune') return tune(job)
    const data = renderSinging(job.notes, job.sampleRate, VOICE_PRESETS[job.voice])
    say({ id: job.id, ok: true, data }, [data.buffer])
  } catch (err) {
    say({ id: job.id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
