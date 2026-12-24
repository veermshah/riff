// The small program that the Claude app, Claude Code or Codex starts. It speaks
// the Model Context Protocol with them over stdin and stdout, and passes each
// tool call on to the running Riff app. It answers the rest by itself, so it
// works, and can say what is wrong, when Riff is closed.
//
// It runs on its own, outside the app, so it may only use Node.
// Protocol: https://modelcontextprotocol.io/specification/2026-07-28

import { readFileSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { INSTRUCTIONS, TOOLS, isTool } from '@shared/connector/tools'
import { version } from '../../../package.json'
import { lineReader } from './lines'
import type { Door } from './server'

/** Where Riff left its address: given, or next to this file. */
const FOLDER = process.argv[2] ?? dirname(process.argv[1])
const CLOSED = "Riff isn't reachable. Ask the musician to open Riff on this computer and check that the connector is turned on in its Settings, then try again."
const PATIENCE = 60_000
const MAX_LINE = 4_000_000

type Json = Record<string, unknown>
interface Reply { ok: boolean; text: string }

// ---------------------------------------------------------------------------
// Riff's side
// ---------------------------------------------------------------------------

let client = ''
let link: Promise<Socket> | null = null
let lastId = 0
const waiting = new Map<number, (r: Reply) => void>()

function connect(): Promise<Socket> {
  return (link ??= new Promise<Socket>((resolve, reject) => {
    // Read every time: Riff makes a new address and secret whenever it starts.
    const door = JSON.parse(readFileSync(join(FOLDER, 'connector.json'), 'utf8')) as Door
    const socket = createConnection(door.socket)
    let open = false
    const gone = () => {
      link = null
      reject(new Error('closed'))
      for (const done of waiting.values()) done({ ok: false, text: open ? 'Riff was closed before it answered, so the change may not have been made. Read the song again before repeating it.' : CLOSED })
      waiting.clear()
    }
    socket.on('connect', () => socket.write(`${JSON.stringify({ secret: door.secret, client })}\n`))
    socket.on('error', () => socket.destroy())
    socket.on('close', gone)
    socket.on('data', lineReader((line) => {
      let m: Json
      try {
        m = object(JSON.parse(line))
      } catch {
        return void socket.destroy()
      }
      if (!open) {
        if (m.ok !== true) return void socket.destroy()
        open = true
        return resolve(socket)
      }
      waiting.get(m.id as number)?.({ ok: m.ok === true, text: String(m.text) })
      waiting.delete(m.id as number)
    }, MAX_LINE, () => socket.destroy()))
  }).catch((err: unknown) => {
    link = null
    throw err
  }))
}

async function askRiff(tool: string, args: Json): Promise<Reply> {
  let socket: Socket
  try {
    socket = await connect()
  } catch {
    return { ok: false, text: CLOSED }
  }
  const id = ++lastId
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id)
      resolve({ ok: false, text: "Riff didn't answer in time. Read the song again to see whether the change was made." })
    }, PATIENCE)
    waiting.set(id, (r) => { clearTimeout(timer); resolve(r) })
    socket.write(`${JSON.stringify({ id, tool, args, client })}\n`)
  })
}

// ---------------------------------------------------------------------------
// The assistant's side. Newer assistants put the protocol version in every
// request; older ones start with a handshake. Both are served.
// ---------------------------------------------------------------------------

const MODERN = '2026-07-28'
const HANDSHAKE = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const META = 'io.modelcontextprotocol/'
const SERVER = { name: 'riff', title: 'Riff', version }

class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Json) { super(message) }
}

const object = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})

function meet(info: unknown) {
  const { name } = object(info)
  if (typeof name !== 'string' || name === client) return
  client = name.slice(0, 200)
}

async function answer(method: string, params: Json): Promise<Json> {
  const meta = object(params._meta)
  const spoken = meta[`${META}protocolVersion`]
  const modern = spoken !== undefined
  if (modern) {
    if (spoken !== MODERN) throw new RpcError(-32022, 'Unsupported protocol version', { supported: [MODERN, ...HANDSHAKE], requested: spoken })
    if (!meta[`${META}clientCapabilities`]) throw new RpcError(-32602, `Missing ${META}clientCapabilities`)
    meet(meta[`${META}clientInfo`])
  }
  const result = (r: Json) => (modern ? { resultType: 'complete', ...r, _meta: { [`${META}serverInfo`]: SERVER } } : r)
  /** How long a list may be kept: these only change with a new version of Riff. */
  const keep = modern ? { ttlMs: 3_600_000, cacheScope: 'public' } : {}

  switch (method) {
    case 'server/discover':
      if (!modern) break
      // Riff shows who is connected, so say hello before the first request.
      void connect().catch(() => {})
      return result({ supportedVersions: [MODERN], capabilities: { tools: {} }, instructions: INSTRUCTIONS, ...keep })
    case 'initialize': {
      meet(params.clientInfo)
      void connect().catch(() => {})
      const wanted = params.protocolVersion as string
      return { protocolVersion: HANDSHAKE.includes(wanted) ? wanted : HANDSHAKE[0], capabilities: { tools: {} }, serverInfo: SERVER, instructions: INSTRUCTIONS }
    }
    case 'ping':
      if (modern) break
      return {}
    case 'tools/list':
      return result({ tools: TOOLS, ...keep })
    case 'tools/call': {
      if (!isTool(params.name)) throw new RpcError(-32602, `Unknown tool: ${String(params.name).slice(0, 80)}`)
      const { ok, text } = await askRiff(params.name, object(params.arguments))
      return result({ content: [{ type: 'text', text }], ...(ok ? {} : { isError: true }) })
    }
  }
  throw new RpcError(-32601, `Method not found: ${method.slice(0, 80)}`)
}

const send = (m: Json) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
/** Requests under way, and whether the assistant still wants the answer. */
const open = new Set<unknown>()

process.stdin.on('data', lineReader((line) => {
  let m: Json
  try {
    m = JSON.parse(line) as Json
  } catch {
    return void send({ id: null, error: { code: -32700, message: 'Parse error' } })
  }
  const { id, method } = object(m)
  if (typeof method !== 'string') return void send({ id: null, error: { code: -32600, message: 'Invalid request' } })
  const params = object(m.params)
  if (method === 'notifications/cancelled') return void open.delete(params.requestId)
  if (id === undefined || id === null) return
  open.add(id)
  answer(method, params).then(
    (result) => { if (open.delete(id)) send({ id, result }) },
    (err: unknown) => {
      const e = err instanceof RpcError ? err : new RpcError(-32603, 'Internal error')
      if (open.delete(id)) send({ id, error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } })
    }
  )
}, MAX_LINE, () => process.exit(1)))
process.stdin.on('end', () => process.exit(0))
process.stdout.on('error', () => process.exit(0))
