import type { BackingProblem } from '@shared/backingCalls'

/** Something went wrong that the musician can do something about. */
export class BackingError extends Error {
  constructor(public problem: BackingProblem, message: string) {
    super(message)
  }
}

const MESSAGES: Record<BackingProblem, string> = {
  offline: "ACE-Step isn't running on this computer. Start it, then try again.",
  lost: 'ACE-Step stopped answering. It may have closed or run out of memory. Start it again, then try once more.',
  forgotten: 'ACE-Step was restarted while it was working, so this version is gone. Try again.',
  memory: 'Your graphics card ran out of memory. Close other apps that use it, such as games, video editors or browser tabs. If it still happens, work on a shorter song.',
  disk: 'The disk is full, so ACE-Step could not save its files. Free up some space and try again.',
  download: "ACE-Step couldn't download its music model. Check your internet connection and try again. It carries on where it stopped.",
  busy: 'ACE-Step has too many songs waiting. Give it a few minutes, then try again.',
  slow: 'This took far too long, so Riff gave up on it. ACE-Step may be running without a graphics card. Try a shorter song, or start ACE-Step again.',
  locked: 'This ACE-Step asks for a key. Start it without one, so Riff can use it.',
  'bigger-model': "The model that is loaded can't play around a voice. Get the bigger one first.",
  quota: "Today's free time on Hugging Face is used up. It fills up again within a day. A free account gets more of it.",
  cancelled: 'Stopped.',
  failed: "ACE-Step couldn't make this one. Try again, or change the description a little."
}

export const problem = (p: BackingProblem, detail?: string) => new BackingError(p, detail ? `${MESSAGES[p]} It said: ${detail}` : MESSAGES[p])

/** Work out from a server's own words what went wrong. */
export function explain(said: string): BackingError {
  if (/out of memory|OutOfMemory|insufficient free vram|not enough memory|failed to allocate/i.test(said)) return problem('memory')
  if (/no space left|disk (is )?full|not enough (disk )?space/i.test(said)) return problem('disk')
  if (/quota/i.test(said)) return problem('quota')
  if (/queue is full|server busy/i.test(said)) return problem('busy')
  if (/download|huggingface|modelscope|max retries|name resolution|getaddrinfo/i.test(said)) return problem('download')
  const words = said.replace(/\s+/g, ' ').trim()
  // Log lines help nobody; a short sentence might.
  return problem('failed', words && words.length <= 160 && !/traceback|\.py\b|^\d+%|\|/i.test(words) ? words : undefined)
}

const REFUSED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT'])

function codeOf(err: unknown): string {
  const e = err as { code?: string; cause?: { code?: string; errors?: { code?: string }[] } }
  return e?.cause?.code ?? e?.cause?.errors?.[0]?.code ?? e?.code ?? ''
}

export interface Ask {
  signal?: AbortSignal
  /** Give up when nothing has come back after this long. */
  timeout?: number
  method?: string
  headers?: Record<string, string>
  body?: BodyInit
}

export type Fetch = typeof fetch

/** One request. Failing to connect, losing the connection and being cancelled come back as problems. */
export async function request(url: string, { signal, timeout = 20000, ...init }: Ask = {}, using: Fetch = fetch): Promise<Response> {
  const signals = [AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]
  try {
    // A redirect could lead somewhere the musician never agreed to.
    return await using(url, { ...init, redirect: 'error', signal: AbortSignal.any(signals) })
  } catch (err) {
    if (signal?.aborted) throw problem('cancelled')
    throw problem(REFUSED.has(codeOf(err)) ? 'offline' : 'lost')
  }
}

export const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => {
    clearTimeout(timer)
    reject(problem('cancelled'))
  }
  if (signal?.aborted) return reject(problem('cancelled'))
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', stop)
    resolve()
  }, ms)
  signal?.addEventListener('abort', stop, { once: true })
})

const MOST = 700 * 1024 * 1024

/** The whole body, unless it is absurdly large. */
export async function bytesOf(res: Response, signal?: AbortSignal): Promise<Uint8Array> {
  if (Number(res.headers.get('content-length') ?? 0) > MOST) throw problem('failed', 'the audio file is too large')
  try {
    return new Uint8Array(await res.arrayBuffer())
  } catch {
    throw problem(signal?.aborted ? 'cancelled' : 'lost')
  }
}
