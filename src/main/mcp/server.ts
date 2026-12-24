// Where connected assistants reach the running app: a socket in Riff's own
// folder (a named pipe on Windows), not a network port, so web pages and other
// computers can't. Whoever connects also has to know a secret that is made
// anew every time and written where only this user can read it.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ToolAnswer } from '@shared/connectorCalls'
import { clientName } from '@shared/connector/run'
import { isTool } from '@shared/connector/tools'
import { lineReader } from './lines'

/** A 16-bar section for 16 instruments fits several times over. */
const MAX_LINE = 2_000_000
const MAX_CLIENTS = 8
const MAX_WAITING = 8
const HELLO_TIME = 5000

/** The file that tells the bridge where to go and what to say. */
export const DOOR = 'connector.json'
export interface Door {
  socket: string
  secret: string
}

export type Ask = (who: string, tool: string, args: Record<string, unknown>) => Promise<ToolAnswer>

const digest = (s: string) => createHash('sha256').update(s).digest()

export class ConnectorServer {
  private server: Server | null = null
  private secret = ''
  private address = ''
  private sockets = new Set<Socket>()
  private names = new Map<Socket, string>()

  constructor(private dir: string, private ask: Ask, private changed: () => void) {}

  get on() { return !!this.server }
  /** Who is connected, each name once. */
  get clients() { return [...new Set(this.names.values())].sort() }

  async start(): Promise<void> {
    if (this.server) return
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') chmodSync(this.dir, 0o700)
    const server = createServer((s) => this.welcome(s))
    this.secret = randomBytes(32).toString('base64url')
    this.address = this.pickAddress()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.address, resolve)
    })
    if (process.platform !== 'win32') chmodSync(this.address, 0o600)
    this.server = server
    const door: Door = { socket: this.address, secret: this.secret }
    const file = join(this.dir, DOOR)
    writeFileSync(`${file}.new`, JSON.stringify(door), { mode: 0o600 })
    renameSync(`${file}.new`, file)
  }

  stop() {
    if (!this.server) return
    this.server.close()
    this.server = null
    for (const s of this.sockets) s.destroy()
    this.names.clear()
    try {
      // Another copy of Riff may have put its own address here since.
      const file = join(this.dir, DOOR)
      if ((JSON.parse(readFileSync(file, 'utf8')) as Door).secret === this.secret) rmSync(file)
    } catch {
      /* already gone */
    }
    if (process.platform !== 'win32') rmSync(dirname(this.address) === this.dir ? this.address : dirname(this.address), { recursive: true, force: true })
    this.changed()
  }

  private pickAddress(): string {
    if (process.platform === 'win32') return `\\\\.\\pipe\\riff-${randomUUID()}`
    // Left behind by a copy of Riff that didn't get to close properly.
    for (const f of readdirSync(this.dir)) {
      const pid = /^(\d+)\.sock$/.exec(f)?.[1]
      if (pid && !isRunning(+pid)) rmSync(join(this.dir, f), { force: true })
    }
    const here = join(this.dir, `${process.pid}.sock`)
    rmSync(here, { force: true })
    // The system only takes short addresses, and home folders can be long. A fresh private folder does as well.
    return Buffer.byteLength(here) <= 100 ? here : join(mkdtempSync(join(tmpdir(), 'riff-')), 's')
  }

  private welcome(socket: Socket) {
    if (this.sockets.size >= MAX_CLIENTS) return void socket.destroy()
    this.sockets.add(socket)
    let known = false
    let waiting = 0
    const say = (v: unknown) => { if (socket.writable) socket.write(`${JSON.stringify(v)}\n`) }
    const timer = setTimeout(() => socket.destroy(), HELLO_TIME)

    const onLine = (text: string) => {
      let m: Record<string, unknown>
      try {
        m = JSON.parse(text) as Record<string, unknown>
        if (!m || typeof m !== 'object') throw new Error()
      } catch {
        return void socket.destroy()
      }
      if (!known) {
        if (typeof m.secret !== 'string' || !timingSafeEqual(digest(m.secret), digest(this.secret))) {
          say({ ok: false })
          return void socket.end()
        }
        clearTimeout(timer)
        known = true
        this.names.set(socket, clientName(m.client))
        say({ ok: true })
        return this.changed()
      }
      // The assistant only introduces itself with its first request to the bridge.
      if (typeof m.client === 'string' && clientName(m.client) !== this.names.get(socket)) {
        this.names.set(socket, clientName(m.client))
        this.changed()
      }
      const { id, tool, args } = m
      if (typeof id !== 'number') return
      const answer = (a: ToolAnswer) => say({ id, ok: a.ok, text: a.text })
      if (!isTool(tool) || !args || typeof args !== 'object' || Array.isArray(args)) return answer({ ok: false, text: 'Riff has no such tool.' })
      if (waiting >= MAX_WAITING) return answer({ ok: false, text: 'That is too much at once. Wait for the earlier requests to finish.' })
      waiting++
      this.ask(this.names.get(socket) ?? '', tool, args as Record<string, unknown>)
        .catch((): ToolAnswer => ({ ok: false, text: 'Something went wrong in Riff. Try again.' }))
        .then((a) => { waiting--; answer(a) })
    }
    socket.on('data', lineReader(onLine, MAX_LINE, () => socket.destroy()))
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      clearTimeout(timer)
      this.sockets.delete(socket)
      if (this.names.delete(socket)) this.changed()
    })
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}
