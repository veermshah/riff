import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { callJson, type AiContext } from '../src/shared/claude'

// What each AI is really sent, and what is made of what it sends back.

const schema = { type: 'object', additionalProperties: false, required: ['key'], properties: { key: { type: 'string' } } }
const call = { system: 'Look it up.', messages: [{ role: 'user' as const, content: 'which key?' }], schema, searches: 3 }
let server: Server
let base = ''
let asked: { path: string; body: Record<string, unknown> }[] = []
let replies: object[][] = []

beforeEach(async () => {
  asked = []
  server = createServer(async (req: IncomingMessage, res) => {
    let raw = ''
    for await (const c of req) raw += c
    asked.push({ path: req.url!, body: JSON.parse(raw) })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const e of replies.shift() ?? []) res.write(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  process.env.ANTHROPIC_BASE_URL = base
})
afterEach(() => {
  delete process.env.ANTHROPIC_BASE_URL
  server.close()
})

const ctx = (auth: object) => ({ auth, onProgress: () => {} }) as unknown as AiContext
const message = (blocks: object[], stop: string) => [
  { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
  ...blocks.flatMap((b, index) => {
    const { citations = [], ...block } = b as { citations?: object[]; type: string; text?: string }
    return block.type === 'text'
      ? [{ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }, ...citations.map((citation) => ({ type: 'content_block_delta', index, delta: { type: 'citations_delta', citation } })), { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } }, { type: 'content_block_stop', index }]
      : [{ type: 'content_block_start', index, content_block: block }, { type: 'content_block_stop', index }]
  }),
  { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }
]

it('Claude searches, takes a break, and answers in pieces with its sources', async () => {
  const cite = { type: 'web_search_result_location', url: 'https://charts.example/a', title: 'A chart', encrypted_index: 'x', cited_text: 'G minor' }
  replies = [
    message([{ type: 'text', text: 'Let me look.' }, { type: 'server_tool_use', id: 's1', name: 'web_search', input: {} }], 'pause_turn'),
    message([{ type: 'text', text: '{"key": "' }, { type: 'text', text: 'G minor', citations: [cite, cite] }, { type: 'text', text: '"}' }], 'end_turn')
  ]
  expect(await callJson(ctx({ provider: 'anthropic', apiKey: 'k', model: 'claude-opus-5-6' }), call)).toEqual({ ok: true, data: { key: 'G minor' }, sources: [{ url: 'https://charts.example/a', title: 'A chart' }] })
  expect(asked).toHaveLength(2)
  expect(asked[0].body.tools).toEqual([{ type: 'web_search_20260318', name: 'web_search', max_uses: 3 }])
  // Quotes from the web and a fixed answer format don't go together.
  expect(asked[0].body.output_config).toEqual({ effort: 'medium' })
  expect(JSON.stringify(asked[0].body.system)).toContain('JSON Schema')
  expect((asked[1].body.messages as { role: string }[]).map((m) => m.role)).toEqual(['user', 'assistant'])
})

it('Claude without a search is asked as before', async () => {
  replies = [message([{ type: 'text', text: '{"key":"C"}' }], 'end_turn')]
  const { searches: _s, ...plain } = call
  expect(await callJson(ctx({ provider: 'anthropic', apiKey: 'k', model: 'm' }), plain)).toEqual({ ok: true, data: { key: 'C' } })
  expect(asked[0].body.tools).toBeUndefined()
  expect(asked[0].body.output_config).toMatchObject({ format: { type: 'json_schema' } })
})

it('ChatGPT searches too, and says where it looked', async () => {
  replies = [[
    { type: 'response.output_text.delta', delta: '{"key":"Eb major"}' },
    { type: 'response.output_text.annotation.added', annotation: { type: 'url_citation', url: 'https://b.example', title: 'B' } },
    { type: 'response.completed', response: {} }
  ]]
  const auth = { provider: 'chatgpt', model: 'gpt', token: async () => ({ ok: true, token: 't' }), base }
  expect(await callJson(ctx(auth), call)).toEqual({ ok: true, data: { key: 'Eb major' }, sources: [{ url: 'https://b.example', title: 'B' }] })
  expect(asked[0].body).toMatchObject({ tools: [{ type: 'web_search' }], store: false, stream: true })
})
