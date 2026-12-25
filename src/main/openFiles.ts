import { app, BrowserWindow, dialog } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { projectPaths } from './argv'
import { emit, handle } from './desktop'

// Songs opened from outside the window: a double-click on a .riff file, a path
// on the command line, or File > Open project. They wait in a line until the
// page is ready for one, so nothing is lost while it loads or records.

const waiting: string[] = []
let showWindow = () => {}

function open(paths: string[]) {
  waiting.push(...paths)
  // Before the app is ready the page doesn't exist yet; it asks when it does.
  if (!app.isReady()) return
  showWindow()
  if (paths.length) emit('files:waiting', null)
}

// macOS sends files as events, sometimes before the app is ready.
app.on('open-file', (e, path) => {
  e.preventDefault()
  open([path])
})

/**
 * Two copies of Riff would fight over the same songs, so a second start hands
 * its files to the first and leaves. False means this is that second one.
 */
export function isOnlyCopy(): boolean {
  if (!app.requestSingleInstanceLock()) {
    // Not quit(): that still lets the app get ready, and the connector and sign-ins would start here too.
    app.exit(0)
    return false
  }
  waiting.push(...projectPaths(process.argv.slice(1), process.cwd()))
  app.on('second-instance', (_e, argv, cwd) => open(projectPaths(argv.slice(1), cwd)))
  return true
}

/** How to bring the window to the front, making one if there is none. */
export const onShowWindow = (show: () => void) => void (showWindow = show)

export async function askForProject() {
  const options: Electron.OpenDialogOptions = { properties: ['openFile'], filters: [{ name: 'Riff project', extensions: ['riff', 'json'] }] }
  const win = BrowserWindow.getFocusedWindow()
  const res = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
  if (!res.canceled && res.filePaths.length) open(res.filePaths)
}

handle('files:next', async () => {
  const path = waiting.shift()
  if (!path) return null
  try {
    return { name: basename(path), bytes: new Uint8Array(await readFile(path)) }
  } catch {
    return { error: `Riff couldn't read ${basename(path)}. Check that the file is still there.` }
  }
})
