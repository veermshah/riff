// Asks the musician's ChatGPT plan, through OpenAI's public Responses API.
// https://developers.openai.com/siwc/token-sharing-open-source lists what a
// ChatGPT sign-in may send: always streamed, never stored, and without the
// fields that set limits or sampling.

import type { AiContext, StructuredCall, StructuredResult } from './claude'
import { isStrict, matchesSchema } from './schema'
import type { Source } from './sources'

export type TokenResult = { ok: true; token: string } | { ok: false; error: string }

export interface ChatGptAuth {
  provider: 'chatgpt'
  model: string
  /** A working access token. Pass the one that was turned down to get a newer one. */
  token: (rejected?: string) => Promise<TokenResult>
  /** Told when a usage limit stops a request, so the app can point to ChatGPT's usage page. */
  onLimit?: () => void
  /** Somewhere else to ask, for tests. */
  base?: string
  /** The app's own way onto the network, which knows about proxies. */
  fetch?: typeof fetch
}

export const OPENAI_API = 'https://api.openai.com/v1'

const SIGNED_OUT = "ChatGPT doesn't accept this sign-in any more. Sign in again in Settings."
const LIMIT = 'You reached a usage limit in ChatGPT. It can be the limit of your plan or the one set for Riff. Check your usage in ChatGPT, or try again later.'
const DROPPED = 'The connection dropped before the answer was finished. Try again.'
const BUSY = "ChatGPT isn't available right now. Wait a moment and try again."

interface Failure {
  status: number
  code: string
  param: string
  message: string
}

/** Extras a model refused, so the next request leaves them out from the start. */
const refused = new Set<string>()

type Content = StructuredCall['messages'][number]['content']

/** Cache marks and other Anthropic details mean nothing here; the words are what count. */
const textOf = (content: Content) =>
  typeof content === 'string' ? content : (content ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n\n')

/** Instructions for an answer whose shape can't be enforced on the way. */
export const jsonOnly = (system: string, schema: unknown) =>
  `${system}\n\nAnswer with a single JSON object and nothing else: no introduction, no code fences. It must match this JSON Schema:\n${JSON.stringify(schema)}`

export function requestBody(model: string, c: StructuredCall, leaveOut: ReadonlySet<string> = new Set()): Record<string, unknown> {
  const plain = leaveOut.has(`${model} text`)
  return {
    model,
    store: false,
    stream: true,
    instructions: plain ? jsonOnly(c.system, c.schema) : c.system,
    ...(c.searches ? { tools: [{ type: 'web_search' }], tool_choice: 'auto' } : {}),
    input: c.messages.map((m) => ({ role: m.role, content: textOf(m.content) })),
    ...(leaveOut.has(`${model} reasoning`) ? {} : { reasoning: { effort: c.effort ?? 'medium' } }),
    ...(plain ? {} : { text: { format: { type: 'json_schema', name: 'answer', strict: isStrict(c.schema), schema: c.schema } } })
  }
}

/** The JSON object in an answer, without any words or code fences around it. */
export const bareJson = (text: string) => text.slice(Math.max(0, text.indexOf('{')), text.lastIndexOf('}') + 1)

/** Server-sent events, one parsed object each. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      buffer += done ? `${decoder.decode()}\n\n` : decoder.decode(value, { stream: true })
      const parts = buffer.split(/\r?\n\r?\n/)
      buffer = parts.pop()!
      for (const part of parts) {
        const data = part.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')
        if (!data || data === '[DONE]') continue
        const event: unknown = JSON.parse(data)
        if (event && typeof event === 'object') yield event as Record<string, unknown>
      }
      if (done) return
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

function failure(status: number, raw: unknown): Failure {
  const r = (raw ?? {}) as Record<string, unknown>
  const e = (r.error && typeof r.error === 'object' ? r.error : r) as Record<string, unknown>
  return { status, code: str(e.code), param: str(e.param), message: str(e.message) || str(e.detail) || str(r.error) }
}

/** What went wrong, in words that say what to do about it. */
export function explain(f: Failure): string {
  if (f.code === 'subscription_sharing_usage_limit_exceeded') return LIMIT
  if (f.code === 'subscription_sharing_user_not_eligible') return "Your ChatGPT plan or workspace doesn't include use in other apps. You can use an Anthropic API key instead: add one in Settings."
  if (f.code.startsWith('chatpass_v2')) return "ChatGPT hasn't allowed Riff to use your plan. Sign out and in again in Settings, and leave that permission on."
  if (f.code === 'model_not_found' || (f.code === 'subscription_sharing_unsupported_capability' && f.param === 'model')) return "That model isn't available on your ChatGPT plan. Pick another one in Settings."
  if (f.code === 'context_length_exceeded') return 'The song is too long to send in one go. Ask for one section at a time.'
  if (f.status === 401 || f.code === 'subscription_sharing_invalid_user') return SIGNED_OUT
  if (f.status === 429) return 'ChatGPT is limiting how fast Riff can ask. Wait a minute and try again.'
  if (f.status >= 500 || f.code === 'server_error' || f.code.endsWith('_unavailable')) return BUSY
  if (f.status === 403) return `ChatGPT turned this request down. It may not be offered in your country or workspace.${f.message ? ` It said: ${f.message.slice(0, 200)}` : ''}`
  return `ChatGPT couldn't answer${f.status ? ` (error ${f.status})` : ''}: ${(f.message || f.code || 'no reason given').slice(0, 200)}`
}

const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const id = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(id); resolve() }, { once: true })
})

/** One streamed request. 'mismatch' means it finished but the answer doesn't fit the schema. */
export async function openai({ auth, onProgress, signal }: AiContext<ChatGptAuth>, c: StructuredCall): Promise<StructuredResult | 'mismatch'> {
  const { model } = auth
  let rejected: string | undefined
  let waits = 0
  try {
    for (;;) {
      if (signal?.aborted) return { ok: false, error: 'Cancelled.' }
      const access = await auth.token(rejected)
      if (!access.ok) return access
      const res = await (auth.fetch ?? fetch)(`${auth.base ?? OPENAI_API}/responses`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(requestBody(model, c, refused)),
        redirect: 'error',
        signal
      })
      if (res.ok && res.body) {
        const answer = await readAnswer(res.body, c, onProgress, auth)
        return signal?.aborted ? { ok: false, error: 'Cancelled.' } : answer
      }

      const f = failure(res.status, await res.json().catch(() => null))
      // Turned down once: the sign-in may only need renewing.
      if (f.status === 401 && !rejected) {
        rejected = access.token
        continue
      }
      // Leave out what this model can't do and ask again. The answer is checked here in any case.
      const extra = f.status === 400 ? ['text', 'reasoning'].find((x) => (f.param === x || f.param.startsWith(`${x}.`)) && !refused.has(`${model} ${x}`)) : undefined
      if (extra) {
        refused.add(`${model} ${extra}`)
        continue
      }
      if (f.status >= 500 && waits < 2) {
        await pause(1000 * 3 ** waits++, signal)
        continue
      }
      if (f.code === 'subscription_sharing_usage_limit_exceeded') auth.onLimit?.()
      return { ok: false, error: explain(f) }
    }
  } catch {
    return { ok: false, error: signal?.aborted ? 'Cancelled.' : "Couldn't reach ChatGPT. Check your internet connection and try again." }
  }
}

async function readAnswer(body: ReadableStream<Uint8Array>, c: StructuredCall, onProgress: (n: number) => void, auth: ChatGptAuth): Promise<StructuredResult | 'mismatch'> {
  let text = ''
  let declined = false
  const sources: Source[] = []
  try {
    for await (const e of events(body)) {
      const response = (e.response ?? {}) as Record<string, unknown>
      if (e.type === 'response.output_text.delta') {
        text += str(e.delta)
        onProgress(text.length)
      } else if (e.type === 'response.output_text.annotation.added') {
        const a = (e.annotation ?? {}) as Record<string, unknown>
        if (a.type === 'url_citation' && str(a.url)) sources.push({ title: str(a.title), url: str(a.url) })
      } else if (e.type === 'response.refusal.delta' || e.type === 'response.refusal.done') {
        declined = true
      } else if (e.type === 'response.completed') {
        if (declined) return { ok: false, error: 'ChatGPT declined this request. Try rephrasing it.' }
        const answer = checked(text, c.schema)
        return answer !== 'mismatch' && answer.ok && sources.length ? { ...answer, sources } : answer
      } else if (e.type === 'response.incomplete') {
        const why = str((response.incomplete_details as Record<string, unknown> | null)?.reason)
        return { ok: false, error: why === 'content_filter' ? 'ChatGPT declined this request. Try rephrasing it.' : (c.tooLongMessage ?? 'The answer was too long to finish.') }
      } else if (e.type === 'response.failed' || e.type === 'error') {
        const f = failure(0, e.type === 'error' ? e : response)
        if (f.code === 'subscription_sharing_usage_limit_exceeded') auth.onLimit?.()
        return { ok: false, error: f.code === 'rate_limit_exceeded' ? explain({ ...f, status: 429 }) : explain(f) }
      }
    }
  } catch {
    /* the connection was lost, or an event couldn't be read */
  }
  return { ok: false, error: DROPPED }
}

function checked(text: string, schema: unknown): StructuredResult | 'mismatch' {
  const json = bareJson(text)
  try {
    return matchesSchema(schema, JSON.parse(json)) ? { ok: true, text: json } : 'mismatch'
  } catch {
    return 'mismatch'
  }
}

export interface AiModel {
  id: string
  name: string
}

/** The models this account may use, in the order OpenAI lists them. */
export async function listModels(token: string, base = OPENAI_API, web: typeof fetch = fetch): Promise<AiModel[]> {
  const res = await web(`${base}/models`, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(explain(failure(res.status, await res.json().catch(() => null))))
  const { models } = (await res.json()) as { models?: unknown }
  return (Array.isArray(models) ? models : []).flatMap((m: Record<string, unknown> | null) => {
    const id = str(m?.slug)
    return id && m?.visibility === 'list' ? [{ id: id.slice(0, 100), name: (str(m.display_name) || id).slice(0, 60) }] : []
  }).slice(0, 40)
}
