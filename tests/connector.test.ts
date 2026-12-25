import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { build, type Rolldown } from 'vite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { commands, makeBundle } from '../src/main/mcp/bundle'
import { ConnectorServer, type Ask } from '../src/main/mcp/server'
import { clientName, runTool } from '../src/shared/connector/run'
import { TOOLS } from '../src/shared/connector/tools'
import { emptyProject, layout, newLane, normalizeProject, type Project } from '../src/shared/project'
import { onlyMine } from './helpers/onlyMine'

const note = (pitch: string, start = 0, length = 4) => ({ pitch, start, length, velocity: 0.8 })

const song = (): Project => normalizeProject({
  title: 'Test', bpm: 120, key: 'C major', lyrics: '[Verse]\nMy own line',
  sections: [{ id: 'v', name: 'Verse', bars: 2, notes: { keys: [note('C4')], gtr: [note('E3', 16)] } }, { id: 'c', name: 'Chorus', bars: 2, notes: { keys: [note('G4')] } }],
  slots: [{ id: '1', section: 'v' }, { id: '2', section: 'c' }, { id: '3', section: 'v' }],
  parts: [{ id: 'keys', name: 'Keys', instrument: 'keys' }, { id: 'gtr', name: 'Guitar', instrument: 'pluck', locked: true }, { id: 'dr', name: 'Drums', instrument: 'drums' }]
})
const run = (p: Project, tool: string, args: Record<string, unknown> = {}) => runTool(p, tool, args, 'Claude')
const refused = (p: Project, tool: string, args: Record<string, unknown>) => {
  const r = run(p, tool, args)
  expect(r.ok).toBe(false)
  expect(r.project).toBeUndefined()
  return r.text
}

describe('what a connected assistant can do', () => {
  it('reads the song and its notes', () => {
    const { text } = run(song(), 'read_song')
    for (const part of ['"Test", 120 bpm, C major', 'Guitar (pluck, volume 0.8, LOCKED)', 'Order: Verse > Chorus > Verse', 'My own line']) expect(text).toContain(part)
    expect(run(emptyProject(), 'read_song').text).toMatch(/empty song.*"Verse"/)
    const section = run(song(), 'read_section', { section: 'verse' }).text
    expect(section).toContain('steps 0 to 31')
    expect(section).toContain('Keys (keys): C4 0 4 0.8')
    expect(section).toContain('Silent here: Drums')
    expect(run(song(), 'read_section', { section: 'verse', part: 'guitar' }).text).not.toContain('Keys')
    expect(refused(song(), 'read_section', { section: 'Bridge' })).toContain('"Verse", "Chorus"')
  })

  it('writes notes, cleans them, and leaves everything else alone', () => {
    const p = song()
    const r = run(p, 'write_section', { section: 'Verse', parts: [{ part: 'drums', notes: [note('kick'), note('kick'), note('C4'), note('snare', 99)] }, { part: 'Bass', instrument: 'bass', notes: [note('C2', 30, 50)] }] })
    expect(r).toMatchObject({ ok: true, did: 'wrote Drums and Bass in the Verse' })
    const next = r.project!
    expect(next.sections[0].notes.dr).toEqual([note('kick')])
    expect(r.text).toContain('3 left out')
    const bass = next.parts.find((x) => x.name === 'Bass')!
    expect(next.sections[0].notes[bass.id]).toEqual([note('C2', 30, 2)])
    expect(next.sections[0].notes.keys).toEqual(p.sections[0].notes.keys)
    expect(next.sections[1]).toEqual(p.sections[1])
    expect(next.ai).toMatchObject({ notes: true })
    expect(run(next, 'write_section', { section: 'Verse', parts: [{ part: 'Drums', notes: [] }] }).project!.sections[0].notes.dr).toBeUndefined()
  })

  it("never touches the musician's own playing", () => {
    expect(refused(song(), 'write_section', { section: 'Verse', parts: [{ part: 'Keys', notes: [note('D4')] }, { part: 'Guitar', notes: [] }] })).toMatch(/LOCKED.*Nothing was changed/)
    expect(refused(song(), 'write_section', { section: 'Verse', bars: 1, parts: [{ part: 'Keys', notes: [note('D4')] }] })).toMatch(/LOCKED and plays past bar 1/)
    expect(refused(song(), 'set_song', { bpm: 90 })).toMatch(/can't follow a new tempo/)
    expect(run(song(), 'set_song', { bpm: 120, title: 'New' }).project).toMatchObject({ title: 'New', bpm: 120 })
  })

  it('builds a new song section by section', () => {
    let p = emptyProject()
    p = run(p, 'set_song', { title: 'Rain\u202e\n<b>', bpm: 9000, key: 'A minor' }).project!
    expect(p).toMatchObject({ title: 'Rain <b>', bpm: 220, key: 'A minor' })
    p = run(p, 'write_section', { section: 'Chorus', bars: 4, parts: [{ part: 'Keys', instrument: 'keys', notes: [note('A3')] }] }).project!
    // The empty section a new song starts with is used, not left as silence at the front.
    expect(p.sections.map((s) => [s.name, s.kind, s.bars])).toEqual([['Chorus', 'chorus', 4]])
    p = run(p, 'write_section', { section: 'Verse', parts: [{ part: 'Keys', notes: [note('E3')] }] }).project!
    const r = run(p, 'set_song', { order: ['verse', 'Chorus', 'Verse', 'Chorus'] })
    expect(layout(r.project!).map((l) => l.section.name)).toEqual(['Verse', 'Chorus', 'Verse', 'Chorus'])
    expect(refused(r.project!, 'set_song', { order: ['Verse'] })).toMatch(/would delete it/)
    expect(run(r.project!, 'set_song', { order: ['Verse', 'Chorus', 'Verse', 'Chorus'] }).project).toBeUndefined()
  })

  it('writes words and ideas, and credits who wrote them', () => {
    const p = runTool(song(), 'write_lyrics', { lyrics: '[Verse]\r\nHello\u0007' }, 'Codex').project!
    expect(p.lyrics).toBe('[Verse]\nHello')
    expect(p.ai).toMatchObject({ lyrics: true, by: ['Codex'] })
    expect(run(p, 'write_plan', { theme: 'Leaving home' }).project!.idea?.theme).toBe('Leaving home')
    // A song that has begun keeps its shape; its own words stay the musician's.
    const mine = { ...p, idea: { theme: 'x', hook: 'my line', hookMine: true, sections: [{ name: 'Verse', bars: 4, says: '', lines: ['said by me'] }] } }
    const next = run(mine, 'write_plan', { theme: 'Leaving home', mood: 'tired', sections: [{ name: 'verse', says: 'the door', lines: ['put in my mouth'] }] }).project!
    expect(next.idea).toEqual({ theme: 'Leaving home', mood: 'tired', hook: 'my line', hookMine: true, sections: [{ name: 'verse', bars: 8, says: 'the door', lines: ['said by me'] }] })
    expect(next.sections).toEqual(p.sections)
    expect(run(mine, 'write_plan', { theme: 'a', hook: 'their line' }).project!.idea).not.toHaveProperty('hookMine')
    expect(refused(p, 'write_plan', { theme: 'a', sections: 'verse' })).toMatch(/has to be a list/)
    expect(run(p, 'add_part', { name: 'Rhodes', instrument: 'electric-piano-1' }).ok || run(p, 'add_part', { name: 'Rhodes', instrument: 'keys' }).ok).toBe(true)
  })

  it('lays an empty song out from a plan', () => {
    const { project: p, text } = run(emptyProject(), 'write_plan', { theme: 'Home', title: 'Kitchen Radio', sections: [{ name: 'Verse 1', says: 'a' }, { name: 'Chorus', bars: 4, says: 'b' }, { name: 'Verse 2', says: 'c' }, { name: 'Chorus', says: 'b' }] })
    expect(p!.title).toBe('Kitchen Radio')
    expect(p!.slots).toHaveLength(4)
    expect(p!.sections.map((s) => [s.name, s.bars])).toEqual([['Verse 1', 8], ['Chorus', 4], ['Verse 2', 8]])
    expect(p!.lyrics).toContain('[Verse 2]')
    expect(p!.ai?.lyrics).not.toBe(true)
    expect(text).toContain('Verse 1 (8 bars) > Chorus (4 bars)')
    expect(run(p!, 'read_song', {}).text).toContain('- Chorus, 4 bars: b')
  })

  it('turns down nonsense with something to act on', () => {
    const p = song()
    for (const [tool, args, why] of [
      ['write_lyrics', { lyrics: 'x'.repeat(20001) }, /too long/], ['write_lyrics', { lyrics: 5 }, /has to be text/], ['write_plan', {}, /missing/],
      ['add_part', { name: 'Keys', instrument: 'keys' }, /already an instrument/], ['add_part', { name: 'X', instrument: 'kazoo' }, /not a sound/], ['add_part', { name: ' ', instrument: 'keys' }, /needs a name/],
      ['write_section', { section: 'Verse', parts: [] }, /at least one/], ['write_section', { section: 'Verse', bars: 99, parts: [{}] }, /1 to 16/],
      ['write_section', { section: 'Verse', parts: [{ part: 'Kazoo', notes: [] }] }, /no instrument called "Kazoo"/], ['write_section', { section: 'Verse', parts: [{ part: 'Keys', notes: [note('kick')] }] }, /None of the notes/],
      ['set_song', { order: 'Verse' }, /list of/], ['format_disk', {}, /no such tool/]
    ] as [string, Record<string, unknown>, RegExp][]) expect(refused(p, tool, args)).toMatch(why)
    const recorded = { ...emptyProject(), lanes: [{ ...newLane('Me', 'vocal'), clips: [{ id: 'c', take: 't', start: 0, offset: 0, length: 1 }] }] }
    expect(refused(recorded, 'set_song', { key: 'D minor' })).toMatch(/recorded/)
  })

  it('shows names that are fit to show', () => {
    expect(['claude-ai', 'claude-code', 'codex-mcp-client', 'My\u202eTool\n<img src=x>', '', 7].map(clientName)).toEqual(['Claude', 'Claude Code', 'Codex', 'My Tool img srcx', 'An assistant', 'An assistant'])
  })
})

// ---------------------------------------------------------------------------

let dir = ''
let script = ''
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'riff-mcp-'))
  script = join(dir, 'bridge.mjs')
  const out = await build({
    configFile: false, logLevel: 'error', resolve: { alias: { '@shared': resolve('src/shared') } },
    build: { write: false, ssr: resolve('src/main/mcp/bridge.ts'), target: 'node20' }
  }) as Rolldown.RolldownOutput
  writeFileSync(script, out.output[0].code)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** Talks to the bridge the way an assistant's app does. */
class Assistant {
  private child: ChildProcess
  private answers = new Map<unknown, (m: Record<string, unknown>) => void>()
  private last = 0
  constructor(folder: string) {
    this.child = spawn(process.execPath, [script, folder], { stdio: ['pipe', 'pipe', 'inherit'] })
    let held = ''
    this.child.stdout!.on('data', (d: Buffer) => {
      const lines = (held + d.toString()).split('\n')
      held = lines.pop()!
      for (const m of lines.map((l) => JSON.parse(l) as Record<string, unknown>)) this.answers.get(m.id)?.(m)
    })
  }
  raw(m: unknown) { this.child.stdin!.write(typeof m === 'string' ? `${m}\n` : `${JSON.stringify(m)}\n`) }
  ask(method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const id = ++this.last
    return new Promise((r) => { this.answers.set(id, r); this.raw({ jsonrpc: '2.0', id, method, params }) })
  }
  tool = async (name: string, args: Record<string, unknown> = {}) => (await this.ask('tools/call', { name, arguments: args })).result as { content: { text: string }[]; isError?: boolean }
  close() { this.child.kill() }
}

describe('the way in', () => {
  let folder = ''
  let server: ConnectorServer
  let assistant: Assistant
  const ask = vi.fn<Ask>()
  const changed = vi.fn()

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'riff-door-'))
    ask.mockReset().mockImplementation(async (who, tool) => ({ ok: true, text: `${who} asked ${tool}` }))
    server = new ConnectorServer(folder, ask, changed)
    await server.start()
    assistant = new Assistant(folder)
  })
  afterEach(() => {
    assistant.close()
    server.stop()
    rmSync(folder, { recursive: true, force: true })
  })
  const hello = (name = 'claude-ai', protocolVersion = '2025-06-18') => assistant.ask('initialize', { protocolVersion, capabilities: {}, clientInfo: { name, version: '1' } })

  it('serves assistants that start with a handshake', async () => {
    const { result } = await hello()
    expect(result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'riff' } })
    expect((await hello('claude-ai', '1999-01-01')).result.protocolVersion).toBe('2025-11-25')
    await vi.waitFor(() => expect(server.clients).toEqual(['Claude']))
    expect((await assistant.ask('tools/list')).result.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map((t) => t.name))
    expect(await assistant.tool('read_song')).toEqual({ content: [{ type: 'text', text: 'Claude asked read_song' }] })
    ask.mockResolvedValueOnce({ ok: false, text: 'It is locked.' })
    expect(await assistant.tool('write_section')).toEqual({ content: [{ type: 'text', text: 'It is locked.' }], isError: true })
    expect((await assistant.ask('ping')).result).toEqual({})
    expect((await assistant.ask('tools/call', { name: 'rm' })).error.code).toBe(-32602)
    expect((await assistant.ask('resources/list')).error.code).toBe(-32601)
  })

  it('serves assistants that say who they are in every request', async () => {
    const meta = (v = '2026-07-28') => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': v, 'io.modelcontextprotocol/clientInfo': { name: 'codex-mcp-client' }, 'io.modelcontextprotocol/clientCapabilities': {} } })
    expect((await assistant.ask('server/discover', meta())).result).toMatchObject({ resultType: 'complete', supportedVersions: ['2026-07-28'], cacheScope: 'public', ttlMs: expect.any(Number) })
    expect((await assistant.ask('tools/list', meta())).result).toMatchObject({ resultType: 'complete', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'riff' } } })
    expect((await assistant.ask('tools/call', { ...meta(), name: 'read_song' })).result).toMatchObject({ resultType: 'complete', content: [{ text: 'Codex asked read_song' }] })
    expect((await assistant.ask('tools/list', meta('2030-01-01'))).error).toMatchObject({ code: -32022, data: { requested: '2030-01-01' } })
    expect((await assistant.ask('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } })).error.code).toBe(-32602)
  })

  it('says so when Riff is closed, and finds it again', async () => {
    await hello()
    server.stop()
    expect(existsSync(join(folder, 'connector.json'))).toBe(false)
    expect(await assistant.tool('read_song')).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/open Riff/) }] })
    await server.start()
    expect((await assistant.tool('read_song')).isError).toBeUndefined()
    ask.mockReturnValueOnce(new Promise(() => {}))
    const lost = assistant.tool('write_section')
    await vi.waitFor(() => expect(ask).toHaveBeenLastCalledWith('Claude', 'write_section', {}))
    server.stop()
    expect((await lost).content[0].text).toMatch(/closed before it answered/)
  })

  it('turns away anyone without the secret, and rubbish', async () => {
    const door = JSON.parse(readFileSync(join(folder, 'connector.json'), 'utf8'))
    for (const f of ['connector.json', '.']) expect(onlyMine(join(folder, f)), f).toBe(true)
    const knock = (text: string) => new Promise<string>((r) => {
      let got = ''
      const s = createConnection(door.socket, () => s.write(text))
      s.on('data', (d) => (got += d)).on('error', () => {}).on('close', () => r(got))
    })
    const call = '{"id":1,"tool":"read_song","args":{}}\n'
    expect(await knock(`{"secret":"wrong"}\n${call}`)).toBe('{"ok":false}\n')
    expect(await knock(call)).toBe('{"ok":false}\n')
    expect(await knock('POST / HTTP/1.1\r\nHost: evil.example\r\n\r\n')).toBe('')
    expect(await knock('x'.repeat(2_100_000))).toBe('')
    expect(ask).not.toHaveBeenCalled()
    // A stale secret from before a restart.
    writeFileSync(join(folder, 'connector.json'), JSON.stringify({ ...door, secret: 'old' }))
    expect((await assistant.tool('read_song')).content[0].text).toMatch(/isn't reachable/)
  })

  it('survives broken input and a cancelled request', async () => {
    assistant.raw('{nope')
    assistant.raw([1])
    ask.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r({ ok: true, text: 'late' }), 60)))
    const answered = vi.fn()
    void assistant.tool('read_song').then(answered)
    await vi.waitFor(() => expect(ask).toHaveBeenCalled())
    assistant.raw({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })
    await new Promise((r) => setTimeout(r, 120))
    expect(answered).not.toHaveBeenCalled()
    expect((await assistant.tool('read_song')).isError).toBeUndefined()
  })
})

describe('adding it to other apps', () => {
  it('packs an extension without secrets in it', () => {
    const files = unzipSync(makeBundle(new TextEncoder().encode('// bridge'), '/home/me/Riff', '1.2.3'))
    const manifest = JSON.parse(strFromU8(files['manifest.json']))
    expect(manifest).toMatchObject({ manifest_version: '0.3', name: 'riff', version: '1.2.3', server: { type: 'node', entry_point: 'server/index.mjs', mcp_config: { command: 'node', args: ['${__dirname}/server/index.mjs', '/home/me/Riff'] } } })
    expect(manifest.tools).toHaveLength(TOOLS.length)
    expect(strFromU8(files['server/index.mjs'])).toBe('// bridge')
  })
  it('writes commands that survive spaces and quotes', () => {
    expect(commands("/Applications/It's Riff.app/Riff", '/a/b.mjs', 'darwin').claude).toBe("claude mcp add riff --scope user --env ELECTRON_RUN_AS_NODE=1 -- '/Applications/It'\\''s Riff.app/Riff' /a/b.mjs")
    expect(commands('C:\\Program Files\\Riff.exe', 'C:\\x\\b.mjs', 'win32').codex).toBe('codex mcp add riff --env ELECTRON_RUN_AS_NODE=1 -- "C:\\Program Files\\Riff.exe" C:\\x\\b.mjs')
  })
})

describe('the sound of a song', () => {
  it('is explained, then set, mixed for each job', () => {
    const guide = run(emptyProject(), 'writing_guide').text
    for (const part of ['save it with set_sound', 'hat x3', 'never reuse'.replace('n', 'N'), 'kit-808', 'piano']) expect(guide).toContain(part)
    const out = run(song(), 'set_sound', { sound: 'clean guitar,\n dry drums', parts: [{ part: 'keys', dirt: 0.4, pan: -0.5, volume: 0.5 }, { part: 'Drums', loose: 0.5, room: 5 }] })
    expect(out.project).toMatchObject({ sound: 'clean guitar, dry drums' })
    expect(out.project!.parts[0]).toMatchObject({ volume: 0.5, mix: { drive: 0.4, pan: -0.5 } })
    expect(out.project!.parts[2]).toMatchObject({ feel: { loose: 0.5 }, mix: { reverb: 0.4 } })
    expect(out.did).toBe('described the sound and set the sound of Keys and Drums')
    refused(song(), 'set_sound', { parts: [{ part: 'Tuba' }] })
    expect(run(song(), 'set_sound').project).toBeUndefined()
  })
  it('gives a new instrument a place in the mix', () => {
    const { project } = run(song(), 'add_part', { name: 'Low', instrument: 'bass' })
    expect(project!.parts.at(-1)!.mix).toMatchObject({ comp: 0.45 })
  })
})
