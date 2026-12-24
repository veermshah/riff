import type { BackingJob, BackingProgress } from '@shared/backingCalls'
import { BackingError, bytesOf, explain, problem, request, wait, type Ask, type Fetch } from './http'

// Talks to ACE-Step 1.5, a free music model running on the musician's own
// computer. It takes a job, is asked how far it is every second or so, and
// hands over a sound file at the end. It has no way to cancel a job, so
// stopping only means Riff stops waiting.

/** Plays around a voice, but slower and with a download of its own. */
export const BIGGER_MODEL = 'acestep-v15-base'
const AUTO_MODEL = 'acestep-v15-turbo'

export interface ServerInfo {
  running: boolean
  loaded: boolean
  model: string
  models: { name: string; loaded: boolean; tasks: string[] }[]
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown) => (typeof v === 'string' ? v : '')

interface Poll {
  state: 'working' | 'done' | 'failed' | 'gone'
  amount: number | null
  said: string
  file: string
  model: string
}

/** Read one answer about a job. The interesting part is JSON inside a string. */
export function readPoll(item: unknown): Poll {
  const row = obj(item)
  let list: unknown = null
  try {
    list = JSON.parse(str(row.result) || '[]')
  } catch {
    /* half-written answers happen; the next one will be whole */
  }
  const first = obj(Array.isArray(list) ? list[0] : list)
  const status = Number(row.status)
  const said = [first.error, first.status_message, row.progress_text].map(str).find((s) => s.trim()) ?? ''
  const progress = typeof first.progress === 'number' && Number.isFinite(first.progress) ? Math.max(0, Math.min(1, first.progress)) : null
  // A server that was restarted has never heard of the job and says "still working, nothing yet".
  const state = status === 1 ? 'done' : status === 2 ? 'failed' : Array.isArray(list) && !list.length ? 'gone' : 'working'
  return { state, amount: progress, said, file: str(first.file), model: str(first.dit_model) }
}

export interface Tempo {
  /** Between questions about a job. */
  poll: number
  /** Without any answer before the connection counts as lost. */
  patience: number
  /** For one version, all in all. The server gives up after an hour itself. */
  limit: number
}

const TEMPO: Tempo = { poll: 1000, patience: 60000, limit: 70 * 60000 }

export class AceStep {
  constructor(readonly address: string, private tempo: Tempo = TEMPO, private using: Fetch = fetch) {}

  /** Ask for JSON and unwrap it. Refusals become problems in plain words. */
  private async ask(path: string, opts: Ask = {}): Promise<unknown> {
    const res = await request(this.address + path, opts, this.using)
    let body: Json
    try {
      body = obj(await res.json())
    } catch {
      if (opts.signal?.aborted) throw problem('cancelled')
      throw problem(res.ok ? 'lost' : 'failed')
    }
    if (res.status === 401 || res.status === 403) throw problem('locked')
    if (res.status === 429) throw problem('busy')
    const said = str(body.detail) || str(body.error)
    if (!res.ok || (typeof body.code === 'number' && body.code >= 400)) throw explain(said)
    return body.data
  }

  private send = (path: string, body: Json, opts: Ask = {}) =>
    this.ask(path, { ...opts, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

  async info(): Promise<ServerInfo> {
    const off: ServerInfo = { running: false, loaded: false, model: '', models: [] }
    let health: Json
    try {
      health = obj(await this.ask('/health', { timeout: 4000 }))
    } catch {
      return off
    }
    // Something else may be listening on this port.
    if (!/ace-step/i.test(str(health.service))) return off
    const list = obj(await this.ask('/v1/models', { timeout: 4000 }).catch((err: unknown) => {
      if (err instanceof BackingError && err.problem === 'locked') throw err
      return {}
    }))
    const models = (Array.isArray(list.models) ? list.models : []).map(obj).map((m) => ({
      name: str(m.name), loaded: m.is_loaded === true, tasks: Array.isArray(m.supported_task_types) ? m.supported_task_types.map(str) : []
    }))
    return { running: true, loaded: health.models_initialized === true, model: str(health.loaded_model) || str(list.default_model), models }
  }

  /** Switch models. A model that isn't on this computer yet is downloaded, which takes as long as it takes. */
  async load(model: string, signal?: AbortSignal, limit = 3 * 60 * 60000): Promise<void> {
    let failed: BackingError | null = null
    const started = Date.now()
    this.send('/v1/init', { model, init_llm: false }, { signal, timeout: limit }).catch((err: BackingError) => {
      // Losing this one request to a time limit on the way says nothing about the download.
      if (err.problem !== 'lost') failed = err
    })
    for (;;) {
      await wait(this.tempo.poll, signal)
      if (failed) throw failed
      const now = await this.info()
      if (now.running && now.model === model && now.models.some((m) => m.name === model && m.loaded)) return
      if (!now.running && Date.now() - started > this.tempo.patience) throw problem('lost')
      if (Date.now() - started > limit) throw problem('slow')
    }
  }

  /** Make one version. */
  async make(job: BackingJob, audio: Uint8Array | null, onProgress: (p: Omit<BackingProgress, 'id'>) => void, signal: AbortSignal): Promise<{ audio: Uint8Array; model: string }> {
    let info = await this.info()
    if (!info.running) throw problem('offline')
    const task = taskOf(job)
    if (job.task === 'vocal' && !info.models.some((m) => m.name === info.model && playsAround(m))) {
      const able = info.models.find(playsAround)
      if (!able) throw problem('bigger-model')
      onProgress({ stage: 'loading', amount: null })
      await this.load(able.name, signal)
      info = await this.info()
    } else if (job.task !== 'vocal' && info.model === BIGGER_MODEL && info.models.some((m) => m.name === AUTO_MODEL)) {
      // The usual model is much faster at everything else.
      onProgress({ stage: 'loading', amount: null })
      await this.load(AUTO_MODEL, signal)
      info = await this.info()
    }

    onProgress({ stage: 'sending', amount: null })
    const id = await this.submit(job, task, info.model, audio, signal)
    const done = await this.follow(id, info.loaded, onProgress, signal)
    onProgress({ stage: 'fetching', amount: null })
    // Only ever fetch from the server the job went to.
    if (!/^\/v1\/audio\?path=/.test(done.file)) throw explain(done.said)
    const res = await request(this.address + done.file, { signal, timeout: 5 * 60000 }, this.using)
    if (!res.ok) throw problem('failed', 'the finished audio was gone')
    return { audio: await bytesOf(res, signal), model: done.model || info.model }
  }

  private async submit(job: BackingJob, task: string, model: string, audio: Uint8Array | null, signal: AbortSignal): Promise<string> {
    const form = new FormData()
    for (const [k, v] of Object.entries(fieldsOf(job, task, model))) for (const x of Array.isArray(v) ? v : [v]) form.append(k, String(x))
    if (audio) form.set('src_audio', new Blob([audio as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }), 'song.wav')
    const data = obj(await this.ask('/release_task', { method: 'POST', body: form, signal, timeout: 5 * 60000 }))
    const id = str(data.task_id)
    if (!id) throw problem('failed')
    return id
  }

  private async follow(id: string, loaded: boolean, onProgress: (p: Omit<BackingProgress, 'id'>) => void, signal: AbortSignal): Promise<Poll> {
    const started = Date.now()
    let heard = Date.now()
    let missing = 0
    for (;;) {
      await wait(this.tempo.poll, signal)
      if (Date.now() - started > this.tempo.limit) throw problem('slow')
      let poll: Poll
      try {
        const rows = await this.send('/query_result', { task_id_list: [id] }, { signal })
        poll = readPoll(Array.isArray(rows) ? rows[0] : null)
        heard = Date.now()
      } catch (err) {
        if (!(err instanceof BackingError) || (err.problem !== 'offline' && err.problem !== 'lost')) throw err
        // Loading a model can keep the server silent for a while.
        if (Date.now() - heard > this.tempo.patience) throw problem('lost')
        continue
      }
      if (poll.state === 'done') return poll
      if (poll.state === 'failed') throw explain(poll.said)
      if (poll.state === 'gone') {
        // The first question can arrive before the job is written down.
        if (++missing >= 3) throw problem('forgotten')
        continue
      }
      missing = 0
      if (!loaded) loaded = (await this.info()).loaded
      onProgress(loaded ? { stage: poll.amount === null || poll.amount <= 0 ? 'waiting' : 'making', amount: poll.amount } : { stage: 'loading', amount: null })
    }
  }
}

/** Can this model play around a voice? The quick ones can't, whatever the list says while they are half downloaded. */
export const playsAround = (m: { name: string; tasks: string[] }) => m.tasks.includes('complete') && !/turbo/i.test(m.name)

const taskOf = (job: BackingJob) =>
  job.task === 'follow' ? 'cover' : job.task === 'new' ? 'text2music' : job.task !== 'vocal' ? 'repaint'
    // One instrument comes back on its own; several come back as one accompaniment.
    : job.instruments?.length === 1 ? 'lego' : 'complete'

/** The job in the server's own terms. */
export function fieldsOf(job: BackingJob, task: string, model: string): Record<string, string | number | boolean | string[]> {
  const quick = /turbo/i.test(model) || !model
  const [from, to] = job.range ?? [0, -1]
  return {
    task_type: task,
    prompt: `${job.prompt}, instrumental, no vocals`,
    lyrics: '[Instrumental]',
    vocal_language: 'unknown',
    bpm: Math.round(job.bpm),
    key_scale: job.key,
    time_signature: '4',
    audio_duration: Math.round(job.seconds * 100) / 100,
    audio_format: 'wav',
    // One at a time: it fits smaller graphics cards, and the first version can be heard sooner.
    batch_size: 1,
    use_random_seed: false,
    seed: job.seed,
    inference_steps: quick ? 8 : 50,
    guidance_scale: quick ? 1 : 7,
    // Let the model that plans words and structure be; the song is already planned.
    thinking: false,
    use_cot_caption: false,
    use_cot_language: false,
    ...(model ? { model } : {}),
    ...(task === 'cover' ? { audio_cover_strength: job.follow ?? 0.7 } : {}),
    ...(task === 'repaint' ? { repainting_start: from, repainting_end: to, chunk_mask_mode: 'explicit', repaint_mode: 'balanced', repaint_wav_crossfade_sec: 0.02 } : {}),
    ...(task === 'lego' ? { track_name: job.instruments![0], repainting_start: 0, repainting_end: -1 } : {}),
    ...(task === 'complete' ? { track_classes: job.instruments ?? [] } : {})
  }
}
