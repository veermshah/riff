// A stand-in for ACE-Step's API server that answers the way the real one is
// documented to, including the ways it goes wrong. Run it on its own with
// `node tests/mocks/aceStep.ts 4313` and change its behaviour with POST /_mock.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Behaviour {
  /** How long a job takes, and how long it sits in the queue first. */
  jobMs: number
  queueMs: number
  /** Loading a model, on the first job or when asked to. */
  loadMs: number
  loaded: boolean
  model: string
  /** Models on the disk. */
  disk: string[]
  fail: '' | 'memory' | 'preflight' | 'download' | 'plain' | 'busy' | 'locked' | 'forget' | 'silent' | 'drop' | 'empty'
  /** What the "music" does to the song's time: seconds late, and how much slower. */
  late: number
  stretch: number
}

interface Job { id: string; at: number; fields: Record<string, string[]>; src: Buffer | null; ready: number }

export interface Mock {
  url: string
  behaviour: Behaviour
  jobs: Job[]
  close(): Promise<void>
}

const START: Behaviour = { jobMs: 300, queueMs: 0, loadMs: 0, loaded: true, model: 'acestep-v15-turbo', disk: ['acestep-v15-turbo'], fail: '', late: 0, stretch: 1 }
const TURBO = ['text2music', 'repaint', 'cover', 'cover-nofsq']
const SR = 48000

export async function mockAceStep(port = 0, change: Partial<Behaviour> = {}): Promise<Mock> {
  const b: Behaviour = { ...START, ...change }
  const jobs: Job[] = []
  const files = new Map<string, Buffer>()
  const wrap = (data: unknown, code = 200, error: string | null = null) => ({ data, code, error, timestamp: Date.now(), extra: null })
  const json = (res: ServerResponse, body: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url!, 'http://mock')
    const body = await read(req)
    if (url.pathname === '/_mock') return json(res, Object.assign(b, JSON.parse(body.toString() || '{}')))
    if (url.pathname === '/_jobs') return json(res, jobs.map((j) => ({ ...j, src: j.src?.length ?? 0 })))
    if (b.fail === 'silent') return void setTimeout(() => res.destroy(), 30000).unref()
    if (b.fail === 'drop') return void res.destroy()
    if (url.pathname === '/health') {
      return json(res, wrap({ status: 'ok', service: 'ACE-Step API', version: '1.0', models_initialized: b.loaded, llm_initialized: false, loaded_model: b.model, loaded_lm_model: null }))
    }
    if (b.fail === 'locked') return json(res, { detail: 'Invalid or missing API key' }, 401)
    if (url.pathname === '/v1/models') {
      return json(res, wrap({
        models: b.disk.map((name) => ({ name, is_default: name === b.model, is_loaded: b.loaded && name === b.model, supported_task_types: /turbo/.test(name) ? TURBO : [...TURBO, 'extract', 'lego', 'complete'] })),
        default_model: b.model, lm_models: [], loaded_lm_model: null, llm_initialized: false
      }))
    }
    if (url.pathname === '/v1/init') {
      const { model } = JSON.parse(body.toString()) as { model: string }
      await new Promise((r) => setTimeout(r, b.loadMs))
      if (b.fail === 'download') return json(res, wrap(null, 500, 'Model initialization failed: HTTPSConnectionPool(host=huggingface.co): Max retries exceeded'))
      if (!b.disk.includes(model)) b.disk = [...b.disk, model]
      b.model = model
      b.loaded = true
      return json(res, wrap({ message: 'Model initialization completed', slot: 1, loaded_model: model, models: [] }))
    }
    if (url.pathname === '/release_task') {
      if (b.fail === 'busy') return json(res, { detail: 'Server busy: queue is full' }, 429)
      const { fields, file } = multipart(body, req.headers['content-type'] ?? '')
      const job: Job = { id: `job-${jobs.length + 1}`, at: Date.now(), fields, src: file, ready: Date.now() + b.queueMs + (b.loaded ? 0 : b.loadMs) + b.jobMs }
      jobs.push(job)
      return json(res, wrap({ task_id: job.id, status: 'queued', queue_position: 1 }))
    }
    if (url.pathname === '/query_result') {
      const { task_id_list: ids } = JSON.parse(body.toString()) as { task_id_list: string[] }
      return json(res, wrap(ids.map(state)))
    }
    if (url.pathname === '/v1/audio') {
      const file = files.get(url.searchParams.get('path') ?? '')
      if (!file) return json(res, { detail: 'Audio file not found' }, 404)
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': file.length })
      return void res.end(file)
    }
    json(res, { detail: 'Not Found' }, 404)
  }

  const state = (id: string) => {
    const job = jobs.find((j) => j.id === id)
    if (!job || b.fail === 'forget') return { task_id: id, result: '[]', status: 0 }
    const now = Date.now()
    const item = { file: '', wave: '', status: 0, create_time: Math.floor(job.at / 1000), env: 'development', prompt: '', lyrics: '', metas: {} }
    if (now - job.at > b.queueMs + (b.loaded ? 0 : b.loadMs)) b.loaded = true
    if (now < job.ready) {
      const amount = b.loaded ? Math.max(0, 1 - (job.ready - now) / b.jobMs) : 0
      return { task_id: id, status: 0, progress_text: 'Generating', result: JSON.stringify([{ ...item, progress: amount, stage: amount > 0 ? 'running' : 'queued' }]) }
    }
    const failed = (progress_text: string, error?: string) => ({ task_id: id, status: 2, progress_text, result: JSON.stringify([{ ...item, status: 2, progress: 0, stage: 'failed', ...(error ? { error } : {}) }]) })
    if (b.fail === 'memory') return failed('torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 1.20 GiB. GPU 0 has a total capacity of 4.00 GiB')
    if (b.fail === 'preflight') return failed('', 'Insufficient free VRAM: need ~6.1 GB, only 3.2 GB available. Reduce batch size (currently 1) or audio duration (currently 180s).')
    if (b.fail === 'download') return failed('', "Failed to download model from HuggingFace: Max retries exceeded")
    if (b.fail === 'plain') return failed(' 37%|###7      | 3/8 [00:02<00:04]')
    if (b.fail === 'empty') return { task_id: id, status: 1, result: JSON.stringify([{ ...item, status: 1, stage: 'succeeded', progress: 1 }]) }
    const path = `/tmp/api_audio/${id}.wav`
    if (!files.has(path)) files.set(path, wavOf(play(job, b)))
    return { task_id: id, status: 1, progress_text: '', result: JSON.stringify([{ ...item, status: 1, file: `/v1/audio?path=${encodeURIComponent(path)}`, progress: 1, stage: 'succeeded', metas: { bpm: 100, duration: 30 }, seed_value: job.fields.seed?.[0] ?? '', dit_model: b.model, lm_model: '' }]) }
  }

  const server: Server = createServer((req, res) => void answer(req, res).catch((err: unknown) => json(res, { detail: String(err) }, 500)))
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, behaviour: b, jobs,
    close: () => new Promise((r) => {
      server.closeAllConnections()
      server.close(() => r())
    })
  }
}

function read(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => resolve(Buffer.concat(parts)))
    req.on('error', reject)
  })
}

function multipart(body: Buffer, type: string): { fields: Record<string, string[]>; file: Buffer | null } {
  const mark = Buffer.from(`--${/boundary=(.+)$/.exec(type)?.[1]}`)
  const fields: Record<string, string[]> = {}
  let file: Buffer | null = null
  for (let at = body.indexOf(mark); at >= 0;) {
    const next = body.indexOf(mark, at + mark.length)
    if (next < 0) break
    const part = body.subarray(at + mark.length + 2, next - 2)
    const split = part.indexOf('\r\n\r\n')
    const head = part.subarray(0, split).toString()
    const content = part.subarray(split + 4)
    const name = /name="([^"]+)"/.exec(head)?.[1] ?? ''
    if (/filename=/.test(head)) file = Buffer.from(content)
    else (fields[name] ??= []).push(content.toString())
    at = next
  }
  return { fields, file }
}

// The "music": the song that was sent, played by someone else, or a plain beat.

function play(job: Job, b: Behaviour): Float32Array[] {
  const f = (k: string, d: number) => Number(job.fields[k]?.[0] ?? d)
  const task = job.fields.task_type?.[0]
  const src = job.src ? readWav(job.src) : null
  let seed = f('seed', 1) || 1
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  if (task === 'repaint' && src) {
    const [from, end] = [f('repainting_start', 0), f('repainting_end', -1)]
    const to = end < 0 ? src[0].length / SR : end
    const n = Math.max(src[0].length, Math.round(to * SR))
    return src.map((c) => Float32Array.from({ length: n }, (_, i) => {
      const t = i / SR
      return t >= from && t < to ? 0.3 * Math.sin(2 * Math.PI * 330 * t) : (c[i] ?? 0)
    }))
  }
  if (task === 'cover' && src) {
    return src.map((c) => {
      const out = new Float32Array(c.length)
      let low = 0
      for (let i = 0; i < out.length; i++) {
        const p = i / b.stretch - b.late * SR
        const k = Math.floor(p)
        const v = k >= 0 && k + 1 < c.length ? c[k] + (c[k + 1] - c[k]) * (p - k) : 0
        low += (v - low) * 0.35
        out[i] = Math.tanh(low * 1.6) * 0.8 + rnd() * 0.003
      }
      return out
    })
  }
  const seconds = f('audio_duration', 30)
  const beat = (60 / f('bpm', 100)) * b.stretch
  const out = new Float32Array(Math.round(seconds * SR))
  const hit = (t: number, length: number, fn: (t: number) => number) => {
    const at = Math.round((t + b.late) * SR)
    for (let i = 0; i < length * SR; i++) if (at + i >= 0 && at + i < out.length) out[at + i] += fn(i / SR)
  }
  for (let i = 0; i * beat < seconds; i++) {
    if (i % 2 === 0) hit(i * beat, 0.2, (t) => (i % 4 ? 0.4 : 0.8) * Math.sin(2 * Math.PI * 55 * t) * Math.exp(-t * 14))
    else hit(i * beat, 0.15, (t) => 0.5 * rnd() * Math.exp(-t * 25))
    for (const h of [0, 0.5]) hit((i + h) * beat, 0.04, (t) => 0.2 * rnd() * Math.exp(-t * 90))
    if (i % 4 === 0) hit(i * beat, 1.2, (t) => 0.2 * Math.sin(2 * Math.PI * (i % 8 ? 98 : 110) * t) * Math.exp(-t * 2))
  }
  return [out, out]
}

export function readWav(buf: Buffer): Float32Array[] {
  const channels = buf.readUInt16LE(22)
  if (buf.readUInt32LE(24) !== SR) throw new Error(`expected ${SR} Hz`)
  const frames = Math.floor((buf.length - 44) / 2 / channels)
  return Array.from({ length: channels }, (_, c) => Float32Array.from({ length: frames }, (_, i) => buf.readInt16LE(44 + (i * channels + c) * 2) / 32768))
}

export function wavOf(ch: Float32Array[]): Buffer {
  const buf = Buffer.alloc(44 + ch[0].length * ch.length * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(buf.length - 8, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(ch.length, 22)
  buf.writeUInt32LE(SR, 24)
  buf.writeUInt32LE(SR * ch.length * 2, 28)
  buf.writeUInt16LE(ch.length * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(buf.length - 44, 40)
  let o = 44
  for (let i = 0; i < ch[0].length; i++) for (const c of ch) o = buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, c[i])) * 32767), o)
  return buf
}

if (process.argv[1]?.endsWith('mocks/aceStep.ts')) {
  const mock = await mockAceStep(Number(process.argv[2] ?? 4313), JSON.parse(process.argv[3] ?? '{}') as Partial<Behaviour>)
  console.log(`mock ACE-Step on ${mock.url}`)
}
