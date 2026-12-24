import { app, BrowserWindow, clipboard, dialog, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConnectorStatus, ToolAnswer } from '@shared/connectorCalls'
import { emit, handle } from '../desktop'
import { connectorWanted, wantConnector } from '../settings'
import bridgePath from './bridge?modulePath'
import { commands, makeBundle } from './bundle'
import { ConnectorServer } from './server'

const folder = () => join(app.getPath('userData'), 'connector')
const script = () => join(folder(), 'riff-connector.mjs')
/** Longer than anything takes; a page that never answers must not hold an assistant up for good. */
const PATIENCE = 45_000
const MAX_ANSWER = 200_000

const window = () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null

// ---------------------------------------------------------------------------
// Requests go to the page, which has the song and its undo history.
// ---------------------------------------------------------------------------

const waiting = new Map<string, (a: ToolAnswer) => void>()

function ask(who: string, tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const w = window()
  if (!w) return Promise.resolve({ ok: false, text: "Riff is running but has no window open. Ask the musician to open it, then try again." })
  const id = randomUUID()
  return new Promise((resolve) => {
    const done = (a: ToolAnswer) => {
      clearTimeout(timer)
      waiting.delete(id)
      resolve(a)
    }
    const timer = setTimeout(() => done({ ok: false, text: "Riff didn't answer in time. Read the song again to see whether the change was made." }), PATIENCE)
    waiting.set(id, done)
    // Only one window may answer, or a change would be made twice.
    w.webContents.send('desktop:connector:ask', { id, tool, args, who })
  })
}

handle('connector:answer', (id, answer) => {
  const a = (answer ?? {}) as Partial<ToolAnswer>
  waiting.get(String(id))?.({ ok: a.ok === true, text: String(a.text ?? '').slice(0, MAX_ANSWER) })
})

// ---------------------------------------------------------------------------
// Turning it on and off
// ---------------------------------------------------------------------------

const server = new ConnectorServer(folder(), ask, () => emit('connector:status', status()))
let failed = ''

/** An AppImage runs from a folder that changes every time; its own file stays put. */
const program = () => process.env.APPIMAGE || process.execPath
/** macOS runs an app straight from the download folder out of a hiding place that doesn't last. */
const misplaced = () => process.platform === 'darwin' && process.execPath.includes('/AppTranslocation/')

function status(): ConnectorStatus {
  return {
    on: server.on,
    clients: server.clients,
    problem: failed || (server.on && misplaced() ? 'Move Riff into your Applications folder and open it from there first. Otherwise other apps lose track of it.' : ''),
    commands: commands(program(), script(), process.platform)
  }
}

async function turnOn() {
  failed = ''
  try {
    mkdirSync(folder(), { recursive: true, mode: 0o700 })
    // Copied out of the app, so an update to Riff brings its own along and the address never changes.
    writeFileSync(script(), readFileSync(bridgePath), { mode: 0o600 })
    await server.start()
  } catch (err) {
    console.error('connector', err)
    failed = "Riff couldn't open the connection other apps use. Restart Riff and try again."
  }
}

handle('connector:status', () => status())
handle('connector:switch', async (on) => {
  wantConnector(on === true)
  if (on === true) await turnOn()
  else {
    failed = ''
    server.stop()
  }
  emit('connector:status', status())
  return status()
})
handle('connector:copy', (which) => clipboard.writeText(status().commands[which === 'codex' ? 'codex' : 'claude']))

const bundle = () => makeBundle(readFileSync(bridgePath), folder(), app.getVersion())

handle('connector:install', async () => {
  const file = join(folder(), 'Riff.mcpb')
  try {
    writeFileSync(file, bundle(), { mode: 0o600 })
  } catch {
    return { ok: false, message: "Riff couldn't write the file. Check that this computer has free space." }
  }
  // Resolves to a message when no app opens this kind of file.
  const problem = await shell.openPath(file)
  if (!problem) return { ok: true, message: 'Claude should now ask whether to install Riff. Say yes, and it shows up here as connected.' }
  shell.showItemInFolder(file)
  return { ok: false, message: 'This computer has no Claude app that opens the file, so Riff showed it to you in its folder. Install the Claude desktop app from claude.ai/download, then drag the file into its window.' }
})

handle('connector:save', async () => {
  const w = window()
  const options = { defaultPath: 'Riff.mcpb', filters: [{ name: 'Claude extension', extensions: ['mcpb'] }] }
  const res = await (w ? dialog.showSaveDialog(w, options) : dialog.showSaveDialog(options))
  if (res.canceled || !res.filePath) return null
  await writeFile(res.filePath, bundle())
  return res.filePath
})

void app.whenReady().then(() => { if (connectorWanted()) void turnOn().then(() => emit('connector:status', status())) })
app.on('will-quit', () => server.stop())
