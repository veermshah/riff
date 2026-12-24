import type { BackingProgress } from '@shared/backingCalls'
import { BackingError, bytesOf, explain, problem, request, type Fetch } from './http'

// The same model on someone else's computer: a free public demo on Hugging
// Face (victor/ace-step-jam, MIT). It only takes a description, and only as
// long as the day's free computing time lasts.

export const DEMO = 'https://victor-ace-step-jam.hf.space'
export const DEMO_MODEL = 'acestep-v15-xl-turbo'
/** Longer songs run into the demo's own time limit. */
export const DEMO_SECONDS = 240

interface Ask {
  prompt: string
  seconds: number
  seed: number
}

/** The last thing a stream of server-sent events said. */
export function lastEvent(text: string): { event: string; data: string } {
  let out = { event: '', data: '' }
  for (const block of text.split(/\r?\n\r?\n/)) {
    const event = /^event: *(.*)$/m.exec(block)?.[1] ?? ''
    if (event === 'complete' || event === 'error') out = { event, data: block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n') }
  }
  return out
}

export async function makeOnDemo(ask: Ask, key: string | null, onProgress: (p: Omit<BackingProgress, 'id'>) => void, signal: AbortSignal, using: Fetch = fetch, base = DEMO): Promise<Uint8Array> {
  const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {}
  const url = `${base}/gradio_api/call/generate`
  onProgress({ stage: 'sending', amount: null })
  const body = JSON.stringify({ data: [ask.prompt, '[Instrumental]', Math.min(DEMO_SECONDS, Math.max(10, ask.seconds)), 8, 7, ask.seed, '', 0.8] })
  // Waking the demo up can take a couple of minutes.
  const sent = await request(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body, signal, timeout: 3 * 60000 }, using).catch(unreachable)
  if (sent.status === 401 || sent.status === 403) throw say('Hugging Face did not accept your key. Make a new one, or carry on without.')
  if (!sent.ok) throw sent.status === 429 ? problem('busy') : asleep()
  const { event_id: id } = (await sent.json().catch(() => ({}))) as { event_id?: unknown }
  if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) throw asleep()

  onProgress({ stage: 'waiting', amount: null })
  const res = await request(`${url}/${id}`, { headers, signal, timeout: 10 * 60000 }, using).catch(unreachable)
  if (!res.ok) throw asleep()
  const { event, data } = lastEvent(new TextDecoder().decode(await bytesOf(res, signal)))
  if (event !== 'complete') throw refusal(data)
  let audio: unknown
  try {
    ;[audio] = JSON.parse(data) as unknown[]
  } catch {
    /* handled below */
  }
  const encoded = typeof audio === 'string' ? /^data:audio\/[\w.+-]+;base64,(.+)$/s.exec(audio)?.[1] : undefined
  if (!encoded) throw asleep()
  return new Uint8Array(Buffer.from(encoded, 'base64'))
}

const say = (message: string) => new BackingError('failed', message)
const asleep = () => say('The free demo on Hugging Face is not working right now. Try again later.')

function unreachable(err: unknown): never {
  if (err instanceof BackingError && err.problem === 'cancelled') throw err
  throw say("Riff can't reach Hugging Face. Check your internet connection.")
}

function refusal(data: string) {
  let said = ''
  try {
    const v: unknown = JSON.parse(data)
    said = typeof v === 'string' ? v : String((v as { error?: unknown } | null)?.error ?? '')
  } catch {
    said = data
  }
  // It hides the reason more often than not.
  if (!said || said === 'null') return say('The free demo stopped without saying why. It may be out of order, or your free time for today may be used up. Try again later, or with a free account of your own.')
  return explain(said)
}

export interface KeyCheck {
  ok: boolean
  message: string
}

/** Whether a key may do anything at all, including things Riff has never heard of. */
function grants(v: unknown, name = ''): boolean {
  if (Array.isArray(v)) return name === 'scoped' ? v.some((s) => grants((s as { permissions?: unknown } | null)?.permissions)) : v.length > 0
  if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => grants(x, k))
  return !!v
}

/**
 * A key only has to say who is asking. The demo is run by someone else, who
 * could read the key, so one that can touch the account's files is refused.
 */
export async function checkKey(key: string, using: Fetch = fetch, base = 'https://huggingface.co'): Promise<KeyCheck> {
  if (!/^hf_[A-Za-z0-9]{20,100}$/.test(key)) return { ok: false, message: "That doesn't look like a Hugging Face key. It starts with hf_." }
  let res: Response
  try {
    res = await request(`${base}/api/whoami-v2`, { headers: { Authorization: `Bearer ${key}` } }, using)
  } catch {
    return { ok: false, message: "Riff can't reach Hugging Face to check the key. Check your internet connection." }
  }
  if (!res.ok) return { ok: false, message: res.status === 401 ? 'Hugging Face does not know this key. Copy it again.' : 'Hugging Face could not check the key. Try again in a minute.' }
  const who = (await res.json().catch(() => ({}))) as { auth?: { accessToken?: { role?: string; fineGrained?: Record<string, unknown> } } }
  const token = who.auth?.accessToken
  const harmless = token?.role === 'fineGrained' && !!token.fineGrained && !grants(token.fineGrained)
  return harmless
    ? { ok: true, message: 'Your key is saved on this computer.' }
    : { ok: false, message: 'This key can open or change things in your account, and the demo is run by someone else. Make a fine-grained key and leave every box unticked.' }
}
