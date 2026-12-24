import { BrowserWindow, ipcMain } from 'electron'
import type { DesktopCalls, DesktopEvents } from '@shared/desktop'

type Fn<K extends keyof DesktopCalls> = DesktopCalls[K] extends (...a: infer A) => infer R ? (...a: A) => R | Promise<Awaited<R>> : never

/** Answer a call from the page. Arguments come from the page, so check them. */
export function handle<K extends keyof DesktopCalls>(name: K, fn: Fn<K>) {
  ipcMain.handle(`desktop:${String(name)}`, (_e, ...args) => (fn as (...a: unknown[]) => unknown)(...args))
}

/** Tell every window something happened. */
export function emit<K extends keyof DesktopEvents>(name: K, payload: DesktopEvents[K]) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(`desktop:${String(name)}`, payload)
}
