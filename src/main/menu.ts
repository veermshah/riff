import { app, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import type { MenuPick } from '@shared/appShell'
import { REPO_URL } from '@shared/downloads'
import { emit } from './desktop'
import { looksDaily, openDownloads, setLooksDaily } from './newVersion'
import { askForProject } from './openFiles'

/** The application menu. On macOS, copy and paste in text fields only work because it has them. */
export function setMenu() {
  const mac = process.platform === 'darwin'
  const line: MenuItemConstructorOptions = { type: 'separator' }
  const pick = (what: MenuPick) => () => emit('menu:pick', what)
  const newVersion: MenuItemConstructorOptions[] = [
    { label: 'Check for a new version…', click: openDownloads },
    { label: 'Look for new versions every day', type: 'checkbox', checked: looksDaily(), click: (item) => setLooksDaily(item.checked) }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' }, ...newVersion, line, { role: 'services' }, line,
            { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, line, { role: 'quit' }
          ]
        } as MenuItemConstructorOptions]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open project…', accelerator: 'CmdOrCtrl+O', click: () => void askForProject() },
        { label: 'Save project file…', accelerator: 'CmdOrCtrl+S', click: pick('save') },
        line,
        { role: mac ? 'close' : 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        // The page decides: the text being typed if there is any, otherwise the song.
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: pick('undo') },
        { label: 'Redo', accelerator: 'CmdOrCtrl+Shift+Z', click: pick('redo') },
        line, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, line, { role: 'togglefullscreen' },
        // Reloading throws away a take that is being recorded, so it's only for working on Riff itself.
        ...(app.isPackaged ? [] : [line, { role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[])
      ]
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        ...(mac ? [] : [...newVersion, line]),
        { label: 'Riff on GitHub', click: () => void shell.openExternal(REPO_URL) },
        { label: 'Report a problem…', click: () => void shell.openExternal(`${REPO_URL}/issues`) },
        ...(app.isPackaged ? [{ label: 'Licences and credits', click: () => void shell.openPath(join(process.resourcesPath, 'third-party-notices.txt')) }] : []),
        ...(mac ? [] : [line, { role: 'about' }] as MenuItemConstructorOptions[])
      ]
    }
  ]))

  app.setAboutPanelOptions({ applicationName: 'Riff', applicationVersion: app.getVersion(), copyright: 'Copyright © 2026 Veer Shah. MIT licence.' })
}
