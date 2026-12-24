import Anthropic from '@anthropic-ai/sdk'
import { openai, type ChatGptAuth } from './openai'

export type StructuredResult = { ok: true; text: string } | { ok: false; error: string }

/** The musician's own Anthropic API key. */
export interface AnthropicAuth {
  provider: 'anthropic'
  apiKey: string
  model: string
  /** Web build: the visitor's own key goes straight from their browser to api.anthropic.com. */
  browser?: boolean
}

/** Who answers: whichever AI the musician connected. */
export type AiAuth = AnthropicAuth | ChatGptAuth
export type AiProvider = AiAuth['provider']

/** What every AI feature gets besides its own request. */
export interface AiContext<A = AiAuth> {
  auth: A
  onProgress: (chars: number) => void
  signal?: AbortSignal
}

export interface StructuredCall {
  system: string
  messages: Anthropic.Beta.BetaMessageParam[]
  schema: Record<string, unknown>
  effort?: 'low' | 'medium' | 'high'
  tooLongMessage?: string
}

const BAD_JSON = "The answer came back in a form Riff can't read. Try again."

/** One streamed request whose answer is JSON matching `schema`. Errors come back as friendly messages. */
export async function callStructured(ai: AiContext, call: StructuredCall): Promise<StructuredResult> {
  const messages = [...call.messages]
  // The API needs the conversation to start with a user turn.
  while (messages.length && messages[0].role !== 'user') messages.shift()
  const ask = () => {
    const { auth } = ai
    return auth.provider === 'chatgpt' ? openai({ ...ai, auth }, { ...call, messages }) : anthropic({ ...ai, auth }, { ...call, messages })
  }
  const first = await ask()
  // An answer that never matched the schema is worth one more try.
  return first === 'mismatch' ? resolveMismatch(await ask()) : first
}

const resolveMismatch = (r: StructuredResult | 'mismatch'): StructuredResult => (r === 'mismatch' ? { ok: false, error: BAD_JSON } : r)

/** callStructured, parsed. */
export async function callJson<T = Record<string, unknown>>(ai: AiContext, call: StructuredCall): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const res = await callStructured(ai, call)
  if (!res.ok) return res
  try {
    const data = JSON.parse(res.text) as unknown
    if (data && typeof data === 'object') return { ok: true, data: data as T }
  } catch {
    /* reported below */
  }
  return { ok: false, error: BAD_JSON }
}

async function anthropic({ auth, onProgress, signal }: AiContext<AnthropicAuth>, c: StructuredCall): Promise<StructuredResult | 'mismatch'> {
  const client = new Anthropic({ apiKey: auth.apiKey, dangerouslyAllowBrowser: auth.browser === true })
  try {
    const stream = client.beta.messages.stream(
      {
        model: auth.model,
        max_tokens: 64000,
        // The instructions are the same every time, so later calls read them from the cache.
        system: [{ type: 'text', text: c.system, cache_control: { type: 'ephemeral' } }],
        messages: c.messages,
        thinking: { type: 'adaptive' },
        output_config: { effort: c.effort ?? 'medium', format: { type: 'json_schema', schema: c.schema } },
        // On a safety decline, let the API re-run on a fallback model in the same call.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default'
      },
      { signal }
    )

    let chars = 0
    stream.on('text', (delta) => {
      chars += delta.length
      onProgress(chars)
    })

    const final = await stream.finalMessage()
    if (final.stop_reason === 'refusal') return { ok: false, error: 'Claude declined this request. Try rephrasing it.' }
    if (final.stop_reason === 'max_tokens') return { ok: false, error: c.tooLongMessage ?? 'The answer was too long to finish.' }
    if (final.stop_reason === 'schema_enforcement_failed') return 'mismatch'
    const text = final.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
    return { ok: true, text }
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return { ok: false, error: 'Your API key was rejected. Check it in Settings.' }
    if (err instanceof Anthropic.RateLimitError) return { ok: false, error: 'Rate limited by the API. Wait a moment and try again.' }
    if (err instanceof Anthropic.APIUserAbortError) return { ok: false, error: 'Cancelled.' }
    if (err instanceof Anthropic.APIConnectionError) return { ok: false, error: "Couldn't reach Claude. Check your internet connection and try again." }
    if (err instanceof Anthropic.APIError) return { ok: false, error: `API error ${err.status ?? ''}: ${err.message}` }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
