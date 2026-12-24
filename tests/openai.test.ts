import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callJson, type AiContext, type StructuredCall } from '../src/shared/claude'
import { SONG_RESPONSE_SCHEMA } from '../src/shared/composer'
import { bareJson, explain, listModels, requestBody, type ChatGptAuth } from '../src/shared/openai'
import { isStrict, matchesSchema } from '../src/shared/schema'
import { MockOpenAi, sample } from './mocks/openai'

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['words', 'mood'],
  properties: { words: { type: 'array', items: { type: 'string' } }, mood: { type: 'string', enum: ['happy', 'sad'] } }
}
const good = { kind: 'text' as const, text: JSON.stringify({ words: ['la', 'lä 🎶'], mood: 'sad' }) }

let mock: MockOpenAi
let auth: ChatGptAuth
let model = 0
const token = vi.fn<ChatGptAuth['token']>()
const onLimit = vi.fn()

/** A valid token, got the way the app gets it. */
async function newToken() {
  const back = await fetch(`${mock.url}/api/accounts/authorize?${new URLSearchParams({
    client_id: 'dynamic_agent_client', agent_name_hint: 'Riff', ext_agent_host_id: `urn:uuid:${crypto.randomUUID()}`, response_type: 'code', code_challenge_method: 'S256',
    code_challenge: 'ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0', resource: 'https://api.openai.com/v1', redirect_uri: 'http://127.0.0.1:1/auth/callback', state: 's', nonce: 'n'
  })}`, { redirect: 'manual' })
  const q = new URL(back.headers.get('location')!).searchParams
  const res = await fetch(`${mock.url}/api/accounts/oauth/token`, { method: 'POST', body: new URLSearchParams({
    grant_type: 'authorization_code', code: q.get('code')!, client_id: q.get('client_id')!, code_verifier: 'abc', redirect_uri: 'http://127.0.0.1:1/auth/callback', resource: 'https://api.openai.com/v1'
  }) })
  return ((await res.json()) as { access_token: string }).access_token
}

beforeEach(async () => {
  mock = await new MockOpenAi().start()
  // What a model turned down is remembered by name, so each test has its own.
  const name = `test-${model++}`
  mock.models = [{ slug: name, display_name: name, visibility: 'list' }]
  const t = await newToken()
  token.mockReset().mockResolvedValue({ ok: true, token: t })
  onLimit.mockReset()
  auth = { provider: 'chatgpt', model: name, token, onLimit, base: `${mock.url}/v1` }
})
afterEach(() => mock.stop())

const ask = (over: Partial<StructuredCall> = {}, ai: Partial<AiContext> = {}) =>
  callJson({ auth, onProgress: () => {}, ...ai }, { system: 'Be brief.', messages: [{ role: 'user', content: 'Hi' }], schema: SCHEMA, ...over })
const error = async (r = ask()) => {
  const res = await r
  return res.ok ? '' : res.error
}

describe('asking ChatGPT', () => {
  it('streams an answer and reports progress', async () => {
    const long = { words: Array.from({ length: 300 }, (_, i) => `ünï ${i}`), mood: 'happy' }
    mock.answers = [{ kind: 'text', text: JSON.stringify(long) }]
    const seen: number[] = []
    expect(await ask({}, { onProgress: (n) => seen.push(n) })).toEqual({ ok: true, data: long })
    expect(seen.length).toBeGreaterThan(2)
    expect(seen.at(-1)).toBe(JSON.stringify(long).length)
  })

  it('sends what a ChatGPT sign-in may send, with the words of cached blocks', async () => {
    mock.answers = [good]
    await ask({
      effort: 'high',
      messages: [{ role: 'assistant', content: 'dropped: a conversation starts with the musician' }, { role: 'user', content: [{ type: 'text', text: 'One', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'Two' }] }]
    })
    expect(mock.asked[0]).toEqual({
      model: auth.model, store: false, stream: true, instructions: 'Be brief.', input: [{ role: 'user', content: 'One\n\nTwo' }], reasoning: { effort: 'high' },
      text: { format: { type: 'json_schema', name: 'answer', strict: true, schema: SCHEMA } }
    })
  })

  it('tries once more when the answer does not fit, then gives up', async () => {
    mock.answers = [{ kind: 'text', text: '{"words":[1],"mood":"sad"}' }, good]
    expect((await ask()).ok).toBe(true)
    mock.answers = [{ kind: 'text', text: 'no' }, { kind: 'text', text: '{"words":[],"mood":"angry"}' }]
    expect(await error()).toMatch(/form Riff can't read/)
    expect(mock.asked).toHaveLength(4)
  })

  it('describes the schema in words when the model refuses it, and remembers', async () => {
    mock.answers = [{ kind: 'error', status: 400, code: 'subscription_sharing_unsupported_capability', param: 'text.format' }, { kind: 'text', text: `Sure!\n\`\`\`json\n${good.text}\n\`\`\`` }, good]
    expect((await ask()).ok).toBe(true)
    expect(mock.asked[1]).not.toHaveProperty('text')
    expect(mock.asked[1].instructions).toContain(JSON.stringify(SCHEMA))
    await ask()
    expect(mock.asked).toHaveLength(3)
    expect(mock.asked[2]).not.toHaveProperty('text')
  })

  it('renews a turned-down sign-in once, then asks to sign in again', async () => {
    const fresh = await newToken()
    token.mockReset().mockImplementation(async (rejected) => ({ ok: true, token: rejected ? fresh : 'old' }))
    mock.answers = [good]
    expect((await ask()).ok).toBe(true)
    expect(token.mock.calls).toEqual([[undefined], ['old']])
    token.mockReset().mockResolvedValue({ ok: true, token: 'old' })
    expect(await error()).toMatch(/Sign in again/)
    expect(token).toHaveBeenCalledTimes(2)
  })

  it('says what a limit is, before and after the stream starts', async () => {
    mock.answers = [{ kind: 'error', status: 429, code: 'subscription_sharing_usage_limit_exceeded' }, { kind: 'failed', code: 'subscription_sharing_usage_limit_exceeded' }]
    expect(await error()).toMatch(/usage limit/)
    expect(await error()).toMatch(/usage limit/)
    expect(onLimit).toHaveBeenCalledTimes(2)
    mock.answers = [{ kind: 'error', status: 429, code: 'rate_limit_exceeded' }]
    expect(await error()).toMatch(/Wait a minute/)
    expect(onLimit).toHaveBeenCalledTimes(2)
  })

  it('explains plans, models, countries and refusals', async () => {
    mock.answers = [{ kind: 'error', status: 403, code: 'subscription_sharing_user_not_eligible' }]
    expect(await error()).toMatch(/API key instead/)
    mock.answers = [{ kind: 'error', status: 403, detail: 'Region not supported' }]
    expect(await error()).toMatch(/country.*Region not supported/)
    mock.answers = [{ kind: 'refusal' }]
    expect(await error()).toMatch(/declined/)
    mock.answers = [{ kind: 'incomplete', reason: 'content_filter' }]
    expect(await error()).toMatch(/declined/)
    mock.answers = [{ kind: 'incomplete', reason: 'max_output_tokens' }]
    expect(await error(ask({ tooLongMessage: 'Too long!' }))).toBe('Too long!')
    auth.model = 'gone'
    expect(await error()).toMatch(/Pick another one/)
  })

  it('waits out a hiccup, and reports a lost connection', async () => {
    mock.answers = [{ kind: 'error', status: 503, code: 'subscription_sharing_usage_unavailable' }, good]
    expect((await ask()).ok).toBe(true)
    mock.answers = [{ kind: 'cut' }]
    expect(await error()).toMatch(/connection dropped/)
    auth.base = 'http://127.0.0.1:9'
    expect(await error()).toMatch(/Couldn't reach ChatGPT/)
  })

  it('stops when told to, at any point', async () => {
    const ctrl = new AbortController()
    mock.answers = [{ kind: 'hang' }]
    const running = ask({}, { signal: ctrl.signal, onProgress: () => ctrl.abort() })
    expect(await error(running)).toBe('Cancelled.')
    expect(await error(ask({}, { signal: ctrl.signal }))).toBe('Cancelled.')
    expect(mock.asked).toHaveLength(1)
  })

  it('lists only the models meant to be shown', async () => {
    mock.models.push({ slug: 'secret', display_name: 'Secret', visibility: 'hide' })
    const t = await token()
    expect(await listModels(t.ok ? t.token : '', `${mock.url}/v1`)).toEqual([{ id: auth.model, name: auth.model }])
    await expect(listModels('bad', `${mock.url}/v1`)).rejects.toThrow(/Sign in again/)
  })
})

describe('schemas', () => {
  it('checks the shapes Riff asks for', () => {
    const song = sample(SONG_RESPONSE_SCHEMA)
    expect(matchesSchema(SONG_RESPONSE_SCHEMA, song)).toBe(true)
    expect(matchesSchema(SONG_RESPONSE_SCHEMA, { ...(song as object), song: null })).toBe(false)
    expect(matchesSchema({ type: ['string', 'null'] }, null)).toBe(true)
    expect(matchesSchema({ anyOf: [{ type: 'integer' }, { type: 'null' }] }, 1.5)).toBe(false)
  })
  it('knows which ones OpenAI can enforce exactly', () => {
    expect(isStrict(SONG_RESPONSE_SCHEMA)).toBe(true)
    expect(isStrict({ ...SCHEMA, required: ['words'] })).toBe(false)
    expect(isStrict({ type: 'array', items: { ...SCHEMA, additionalProperties: true } })).toBe(false)
  })
  it('keeps error text short and finds JSON in chatter', () => {
    expect(explain({ status: 418, code: '', param: '', message: 'x'.repeat(999) }).length).toBeLessThan(260)
    expect(bareJson('Here: {"a":1} ok')).toBe('{"a":1}')
    expect(requestBody('m', { system: '', messages: [], schema: {} })).toMatchObject({ reasoning: { effort: 'medium' } })
  })
})
