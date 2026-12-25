import { app, net, shell } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NewVersion } from '@shared/appShell'
import { isNewer, newestRelease, RELEASES_API, RELEASES_URL } from '@shared/downloads'
import { emit, handle } from './desktop'

// Once a day Riff asks GitHub whether there is a newer version and says so in
// the window. It never downloads or installs anything: the app isn't signed,
// so an update that installs itself couldn't be trusted.

const DAY = 24 * 60 * 60 * 1000

interface Stored {
  off?: boolean
  /** When GitHub was last asked, in milliseconds. */
  asked?: number
  newest?: string
  skipped?: string
}

const path = () => join(app.getPath('userData'), 'new-version.json')

function load(): Stored {
  try {
    const s = JSON.parse(readFileSync(path(), 'utf8'))
    return s && typeof s === 'object' ? s : {}
  } catch {
    return {}
  }
}

function save(patch: Stored) {
  try {
    writeFileSync(path(), JSON.stringify({ ...load(), ...patch }))
  } catch {
    // It only means asking again next time.
  }
}

function news(): NewVersion | null {
  const { off, newest, skipped } = load()
  const current = app.getVersion()
  return !off && newest && newest !== skipped && isNewer(newest, current) ? { version: newest, current } : null
}

async function ask() {
  const { off, asked = 0 } = load()
  // A clock that was once set ahead shouldn't silence this for years.
  if (off || (Date.now() - asked < DAY && asked <= Date.now())) return
  save({ asked: Date.now() })
  try {
    const res = await net.fetch(RELEASES_API, { signal: AbortSignal.timeout(20_000), credentials: 'omit' })
    if (!res.ok) return
    const release = newestRelease(await res.json())
    if (!release) return
    save({ newest: release.version })
    const found = news()
    if (found) emit('version:found', found)
  } catch {
    // Offline, most likely. Tomorrow will do.
  }
}

export const looksDaily = () => !load().off
export const setLooksDaily = (on: boolean) => save({ off: !on })
export const openDownloads = () => void shell.openExternal(RELEASES_URL)

export function watchForNewVersion() {
  if (!app.isPackaged) return
  setTimeout(ask, 10_000)
  setInterval(ask, 60 * 60 * 1000)
}

handle('version:new', news)
handle('version:get', openDownloads)
handle('version:skip', () => save({ skipped: load().newest }))
