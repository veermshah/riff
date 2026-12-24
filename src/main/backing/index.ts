import { app, BrowserWindow, dialog, net } from 'electron'
import { AI_TASKS } from '@shared/backing'
import { ADDABLE, type BackingJob, type BackingResult, type BackingStatus, type Done } from '@shared/backingCalls'
import { emit, handle } from '../desktop'
import { readSecret, writeSecret } from '../secrets'
import { AceStep, BIGGER_MODEL, playsAround } from './aceStep'
import { cleanAddress, config, HOME_ADDRESS, isHere, saveConfig } from './config'
import { checkKey, DEMO_MODEL, makeOnDemo } from './huggingFace'
import { BackingError, type Fetch } from './http'
import * as install from './install'

const SECRET = 'huggingface'
const server = () => new AceStep(config().address)
const window = () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
// Chromium's network stack knows about the system's proxy and certificates.
const web: Fetch = (input, init) => net.fetch(input as string, init)

let running: AbortController | null = null

/** Run one job at a time; a new one replaces whatever was left over. */
async function exclusive<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  running?.abort()
  const mine = new AbortController()
  running = mine
  try {
    return await work(mine.signal)
  } finally {
    if (running === mine) running = null
  }
}

const words = (err: unknown) => (err instanceof BackingError ? err.message : 'Something went wrong. Try again.')

handle('backing:status', async (): Promise<BackingStatus> => {
  const { address } = config()
  let problem = ''
  const info = await server().info().catch((err: unknown) => {
    problem = words(err)
    return null
  })
  const able = info?.models.filter(playsAround) ?? []
  return {
    running: !!info?.running,
    starting: install.isStarted() && !info?.running,
    loaded: !!info?.loaded,
    model: info?.model ?? '',
    bigger: able.some((m) => m.name === info?.model) ? 'loaded' : able.length ? 'here' : 'missing',
    address,
    ours: install.isStarted(),
    problem: problem || (info?.running ? '' : install.startFailure()),
    computer: await install.computer(),
    signedIn: !!readSecret<{ key: string }>(SECRET)?.key
  }
})

handle('backing:address', async (raw): Promise<Done> => {
  const address = typeof raw === 'string' ? cleanAddress(raw || HOME_ADDRESS) : null
  if (!address) return { ok: false, message: 'That is not an address. It looks like http://127.0.0.1:8001.' }
  if (!isHere(address) && address !== config().address) {
    // The page can't agree to this on the musician's behalf, so the system asks.
    const opts = {
      type: 'question' as const, buttons: ['Cancel', 'Use it'], defaultId: 0, cancelId: 0, message: `Send your music to ${new URL(address).host}?`,
      detail: 'That is another computer. Your arrangement, and your singing when you ask for a band around it, will be sent there. Only do this with a computer you trust.'
    }
    const win = window()
    const { response } = await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))
    if (response !== 1) return { ok: false, message: '' }
  }
  saveConfig({ address })
  return { ok: true, message: '' }
})

handle('backing:pickFolder', () => install.pickFolder(window()))
handle('backing:start', () => install.start())
handle('backing:stop', () => install.stop())

handle('backing:bigger', () => exclusive(async (signal): Promise<Done> => {
  try {
    const ace = server()
    await ace.load((await ace.info()).models.find(playsAround)?.name ?? BIGGER_MODEL, signal)
    return { ok: true, message: '' }
  } catch (err) {
    return { ok: false, message: words(err) }
  }
}))

handle('backing:cancel', () => running?.abort())

handle('backing:signIn', async (key): Promise<Done> => {
  if (key === null) {
    writeSecret(SECRET, null)
    return { ok: true, message: '' }
  }
  if (typeof key !== 'string') return { ok: false, message: '' }
  const checked = await checkKey(key.trim(), web)
  if (checked.ok) writeSecret(SECRET, { key: key.trim() })
  return checked
})

handle('backing:make', (raw, audio) => exclusive(async (signal): Promise<BackingResult> => {
  const job = checkJob(raw)
  const sound = audio instanceof Uint8Array && audio.byteLength > 44 && audio.byteLength < 400e6 ? audio : null
  if (!job || (job.where === 'computer' && job.task !== 'new' && !sound)) return { ok: false, problem: 'failed', message: 'Riff got something wrong here. Try again.' }
  const progress = (p: { stage: 'sending' | 'waiting' | 'loading' | 'making' | 'fetching'; amount: number | null }) => emit('backing:progress', { id: job.id, ...p })
  try {
    if (job.where === 'huggingface') {
      const prompt = [job.prompt, 'instrumental', `${Math.round(job.bpm)} bpm`, job.key].filter(Boolean).join(', ')
      const made = await makeOnDemo({ prompt, seconds: job.seconds, seed: job.seed }, readSecret<{ key: string }>(SECRET)?.key ?? null, progress, signal, web)
      return { ok: true, audio: made, engine: 'ACE-Step 1.5', model: DEMO_MODEL, seed: job.seed }
    }
    const made = await server().make(job, sound, progress, signal)
    return { ok: true, engine: 'ACE-Step 1.5', seed: job.seed, ...made }
  } catch (err) {
    if (!(err instanceof BackingError)) console.error('backing music', err)
    return { ok: false, problem: err instanceof BackingError ? err.problem : 'failed', message: words(err) }
  }
}))

/** The page is less trusted than this process, so nothing from it is passed on unchecked. */
function checkJob(raw: unknown): BackingJob | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const number = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null)
  const task = AI_TASKS.find((t) => t === r.task)
  const bpm = number(r.bpm, 30, 300)
  const seconds = number(r.seconds, 10, 600)
  const seed = number(r.seed, 0, 2 ** 31 - 1)
  if (!task || bpm === null || seconds === null || seed === null || typeof r.id !== 'string' || typeof r.prompt !== 'string') return null
  const where = r.where === 'huggingface' ? 'huggingface' : 'computer'
  if (where === 'huggingface' && task !== 'new') return null
  const range = Array.isArray(r.range) ? [number(r.range[0], 0, 600), number(r.range[1], 0, 660)] : []
  if ((task === 'redo' || task === 'extend') && (range.length !== 2 || range[0] === null || range[1] === null || range[1] <= range[0])) return null
  const instruments = ADDABLE.filter((x) => Array.isArray(r.instruments) && r.instruments.includes(x))
  if (task === 'vocal' && !instruments.length) return null
  return {
    id: r.id.slice(0, 60), where, task, bpm, seconds, seed: Math.round(seed),
    prompt: r.prompt.replace(/\s+/g, ' ').trim().slice(0, 500) || 'modern pop',
    key: typeof r.key === 'string' && /^[A-G][#b♯♭]? (major|minor)$/i.test(r.key) ? r.key : '',
    follow: number(r.follow, 0, 1) ?? 0.7,
    ...(range.length === 2 && range[0] !== null && range[1] !== null ? { range: [range[0], range[1]] as [number, number] } : {}),
    ...(instruments.length ? { instruments } : {})
  }
}

app.on('will-quit', () => install.stop())
