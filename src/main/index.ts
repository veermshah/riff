import { app, BrowserWindow, dialog, ipcMain, session, shell, systemPreferences } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { AiRunner } from '@shared/aiJobs'
import { safeName } from '@shared/files'
import type { AiJob, AiJobs, FileKind, PickedFile, SettingsPatch } from '@shared/ipc'
import { aiAuth, publicSettings, updateSettings } from './settings'
import './account'
import './backing'
import './chatgpt'
import './mcp'
import './youtube'

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#f3efe6',
    title: 'Riff',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Playback and recording must not slow down when another window is in front.
      backgroundThrottling: false
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url)
    return { action: 'deny' }
  })
  // The page asks to stay open while something in it isn't saved.
  win.webContents.on('will-prevent-unload', (e) => {
    const leave = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Stay', 'Close anyway'], defaultId: 0, cancelId: 0,
      message: 'This song is not saved', detail: 'Save a project file first, or your latest recordings will be lost.'
    })
    if (leave === 1) e.preventDefault()
  })
  // The window only ever shows Riff itself.
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const windowOf = (e: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender)!
const broadcast = (channel: string, payload: unknown) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send(channel, payload))

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

const ai = new AiRunner(async () => aiAuth(), (p) => broadcast('ai-progress', p))

ipcMain.handle('ai', (_e, job: AiJob, req: AiJobs[AiJob][0]) => ai.run(job, req))
ipcMain.handle('cancel-ai', (_e, job: AiJob) => ai.cancel(job))

ipcMain.handle('get-settings', () => publicSettings())
ipcMain.handle('update-settings', (_e, patch: SettingsPatch) => updateSettings(patch))

ipcMain.handle('save-file', async (e, bytes: Uint8Array, name: string, kind: FileKind) => {
  const res = await dialog.showSaveDialog(windowOf(e), {
    defaultPath: `${safeName(name)}.${kind.ext[0]}`,
    filters: [{ name: kind.label, extensions: kind.ext.map((x) => x.split('.').pop()!) }]
  })
  if (res.canceled || !res.filePath) return null
  await writeFile(res.filePath, Buffer.from(bytes))
  return res.filePath
})

ipcMain.handle('open-file', async (e, kind: FileKind): Promise<PickedFile | null> => {
  const res = await dialog.showOpenDialog(windowOf(e), {
    properties: ['openFile'],
    filters: [{ name: kind.label, extensions: kind.ext.map((x) => x.split('.').pop()!) }]
  })
  if (res.canceled || !res.filePaths[0]) return null
  return { name: basename(res.filePaths[0]), bytes: new Uint8Array(await readFile(res.filePaths[0])) }
})

// The page may use the microphone and choose an output, and nothing else that needs asking.
const ALLOWED = new Set(['media', 'speaker-selection'])

function setPermissions() {
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    ALLOWED.has(permission) && details.mediaType !== 'video')
  session.defaultSession.setPermissionRequestHandler((_wc, permission, answer, details) => {
    const video = 'mediaTypes' in details && details.mediaTypes?.includes('video')
    if (!ALLOWED.has(permission) || video) return answer(false)
    // macOS asks once, and only when the app does.
    if (permission === 'media' && process.platform === 'darwin') void systemPreferences.askForMediaAccess('microphone').then(answer)
    else answer(true)
  })
}

app.whenReady().then(() => {
  setPermissions()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
