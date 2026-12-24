import type { Analysis } from '@shared/vocals/tune'
import type { SungNote } from '@shared/vocals/sing'
import type { VoiceId } from '@shared/song'
import type { StoredAudio } from './audio'
import { getAudio, getExtra, putExtra } from './audioStore'
import type { TuneOrder, VocalJob, VocalReply } from './vocalWorker'

// Runs vocal jobs in a worker, or on the main thread if workers are unavailable.

type Done = Extract<VocalReply, { ok: true }> | { need: true }
type Pending = { resolve: (d: Done) => void; reject: (e: Error) => void; onProgress?: (done: number) => void }
let worker: Worker | null | undefined
let nextId = 1
const pending = new Map<number, Pending>()

function getWorker(): Worker | null {
  if (worker !== undefined) return worker
  try {
    worker = new Worker(new URL('./vocalWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<VocalReply>) => {
      const p = pending.get(e.data.id)
      if (!p) return
      if ('progress' in e.data) return p.onProgress?.(e.data.progress)
      pending.delete(e.data.id)
      if ('ok' in e.data && !e.data.ok) p.reject(new Error(e.data.error || 'Vocal processing failed'))
      else p.resolve(e.data as Done)
    }
    worker.onerror = () => {
      for (const p of pending.values()) p.reject(new Error('Vocal processing failed'))
      pending.clear()
      worker = null
    }
  } catch {
    worker = null
  }
  return worker
}

type Unsent = VocalJob extends infer J ? (J extends VocalJob ? Omit<J, 'id'> : never) : never

function post(job: Unsent, transfer: Transferable[] = [], onProgress?: (done: number) => void): Promise<Done> | null {
  const w = getWorker()
  if (!w) return null
  const id = nextId++
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress })
    w.postMessage({ ...job, id }, transfer)
  })
}

/** The recording is not on this computer. */
export class LostRecording extends Error {
  constructor() {
    super('The original recording is not on this computer, so it cannot be retuned.')
  }
}

async function run(order: TuneOrder, onProgress?: (done: number) => void, given?: StoredAudio): Promise<{ data?: Float32Array; sampleRate: number; analysis?: Analysis }> {
  const load = async () => {
    const [raw, analysis] = await Promise.all([given ?? getAudio(order.take, 'raw'), getExtra<Analysis>(order.take, 'analysis')])
    if (!raw) throw new LostRecording()
    // Handed over to the worker for good, and a recording held in memory is still needed here.
    return { samples: new Float32Array(raw.channels[0]), sampleRate: raw.sampleRate, analysis }
  }
  let res = await post({ type: 'tune', ...order }, [], onProgress)
  if (res && 'need' in res) {
    const sound = await load()
    res = await post({ type: 'tune', ...order, sound }, [sound.samples.buffer], onProgress)
  }
  if (res && 'ok' in res) {
    // Measuring is the slow part, so it is done once per recording.
    if (res.fresh && res.analysis) void putExtra(order.take, 'analysis', res.analysis)
    return { data: res.data, sampleRate: res.sampleRate ?? 0, analysis: res.analysis }
  }
  const [{ analyse, autotune }, { makeVoice }, sound] = await Promise.all([import('@shared/vocals/tune'), import('@shared/vocals/voices'), load()])
  const { samples, sampleRate } = sound
  const analysis = analyse(samples, sampleRate)
  if (!order.ctx || !order.tune) return { sampleRate, analysis }
  const ctx = { ...order.ctx, sampleRate }
  const out = order.part ? makeVoice(samples, ctx, order.tune, order.edits, order.part, order.take, analysis) : autotune(samples, ctx, order.tune, order.edits, analysis)
  return { data: new Float32Array(out), sampleRate, analysis }
}

/** Make a take's tuned sound, a double or a harmony, always from the untouched recording. */
export async function tuneTake(order: Required<Pick<TuneOrder, 'ctx' | 'tune'>> & TuneOrder, onProgress?: (done: number) => void, raw?: StoredAudio): Promise<StoredAudio> {
  const { data, sampleRate } = await run(order, onProgress, raw)
  return { sampleRate, channels: [data!] }
}

/** The notes in a recording, for showing and editing them. */
export async function measureTake(take: string, onProgress?: (done: number) => void): Promise<Analysis> {
  return (await run({ take }, onProgress)).analysis!
}

export async function singScore(notes: SungNote[], sampleRate: number, voice: VoiceId): Promise<Float32Array> {
  const viaWorker = await post({ type: 'sing', notes, sampleRate, voice })
  if (viaWorker && 'ok' in viaWorker) return viaWorker.data!
  const { renderSinging, VOICE_PRESETS } = await import('@shared/vocals/sing')
  return renderSinging(notes, sampleRate, VOICE_PRESETS[voice])
}
