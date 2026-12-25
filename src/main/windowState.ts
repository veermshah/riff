import { app, screen, type BrowserWindow, type Rectangle } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The window comes back where it was left.

const path = () => join(app.getPath('userData'), 'window.json')

/** A window nobody can reach is worse than one in the wrong place. */
function reachable(b: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea: d }) =>
    Math.min(b.x + b.width, d.x + d.width) - Math.max(b.x, d.x) > 200 && b.y >= d.y - 10 && b.y < d.y + d.height - 60)
}

export function lastWindow(): Partial<Rectangle> & { maximized?: boolean } {
  try {
    const s = JSON.parse(readFileSync(path(), 'utf8')) as Record<string, unknown>
    const b = { x: Number(s.x), y: Number(s.y), width: Number(s.width), height: Number(s.height) }
    if (!Object.values(b).every(Number.isInteger)) return {}
    const maximized = s.maximized === true
    return reachable(b) ? { ...b, maximized } : { width: b.width, height: b.height, maximized }
  } catch {
    return {}
  }
}

export function rememberWindow(win: BrowserWindow) {
  win.on('close', () => {
    try {
      writeFileSync(path(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }))
    } catch {
      // A full disk shouldn't stop the window from closing.
    }
  })
}
