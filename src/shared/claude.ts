import Anthropic from '@anthropic-ai/sdk'
import { bareJson, jsonOnly, openai, type ChatGptAuth } from './openai'
import { matchesSchema } from './schema'
import { once, type Source } from './sources'

export type StructuredResult = { ok: true; text: string; sources?: Source[] } | { ok: false; error: string }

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
  /** Let the AI look things up on the web, this many times at most. */
  searches?: number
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
export async function callJson<T = Record<string, unknown>>(ai: AiContext, call: StructuredCall): Promise<{ ok: true; data: T; sources?: Source[] } | { ok: false; error: string }> {
  const res = await callStructured(ai, call)
  if (!res.ok) return res
  try {
    const data = JSON.parse(res.text) as unknown
    if (data && typeof data === 'object') return { ok: true, data: data as T, ...(res.sources?.length ? { sources: res.sources } : {}) }
  } catch {
    /* reported below */
  }
  return { ok: false, error: BAD_JSON }
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function anthropic({ auth, onProgress, signal }: AiContext<AnthropicAuth>, c: StructuredCall): Promise<StructuredResult | 'mismatch'> {
  const client = new Anthropic({ apiKey: auth.apiKey, dangerouslyAllowBrowser: auth.browser === true })
  const messages = [...c.messages]
  let chars = 0
  try {
    for (let turn = 0; ; turn++) {
      const stream = client.beta.messages.stream(
        {
          model: auth.model,
          max_tokens: 64000,
          // The instructions are the same every time, so later calls read them from the cache.
          // Searched answers come with quotes from the web, which a fixed format has no place for, so they are asked for JSON in words and checked here.
          system: [{ type: 'text', text: c.searches ? jsonOnly(c.system, c.schema) : c.system, cache_control: { type: 'ephemeral' } }],
          messages,
          ...(c.searches ? { tools: [{ type: 'web_search_20260318' as const, name: 'web_search' as const, max_uses: c.searches }] } : {}),
          thinking: { type: 'adaptive' },
          output_config: { effort: c.effort ?? 'medium', ...(c.searches ? {} : { format: { type: 'json_schema' as const, schema: c.schema } }) },
          // On a safety decline, let the API re-run on a fallback model in the same call.
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default'
        },
        { signal }
      )

      stream.on('text', (delta) => {
        chars += delta.length
        onProgress(chars)
      })

      const final = await stream.finalMessage()
      if (final.stop_reason === 'refusal') return { ok: false, error: 'Claude declined this request. Try rephrasing it.' }
      if (final.stop_reason === 'max_tokens') return { ok: false, error: c.tooLongMessage ?? 'The answer was too long to finish.' }
      if (final.stop_reason === 'schema_enforcement_failed') return 'mismatch'
      // A long search takes a break; sending back what there is so far carries on with it.
      if (final.stop_reason === 'pause_turn' && turn < 4) {
        messages.push({ role: 'assistant', content: final.content as Anthropic.Beta.BetaContentBlockParam[] })
        continue
      }
      const said = final.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      const text = said.map((b) => b.text).join('')
      if (!c.searches) return { ok: true, text }
      const json = bareJson(text)
      if (!matchesSchema(c.schema, parsed(json))) return 'mismatch'
      const sources = said.flatMap((b) => (b.citations ?? []).flatMap((q) => (q.type === 'web_search_result_location' ? [{ title: q.title ?? '', url: q.url }] : [])))
      return { ok: true, text: json, sources: once(sources) }
    }
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return { ok: false, error: 'Your API key was rejected. Check it in Settings.' }
    if (err instanceof Anthropic.RateLimitError) return { ok: false, error: 'Rate limited by the API. Wait a moment and try again.' }
    if (err instanceof Anthropic.APIUserAbortError) return { ok: false, error: 'Cancelled.' }
    if (err instanceof Anthropic.APIConnectionError) return { ok: false, error: "Couldn't reach Claude. Check your internet connection and try again." }
    if (err instanceof Anthropic.APIError) return { ok: false, error: `API error ${err.status ?? ''}: ${err.message}` }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
