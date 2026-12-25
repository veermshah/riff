import { app, net, shell } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NewVersion } from '@shared/appShell'
import { isNewer, newestRelease, RELEASES_API, RELEASES_URL, type Release } from '@shared/downloads'
import { updateFrom } from '@shared/update'
import { emit, handle } from './desktop'
import { clearUpdates, installed, prepare } from './update'

// Riff keeps itself up to date: it asks GitHub for a newer version when it
// opens and every few hours, fetches it in the background, and puts it in when
// the musician closes the app. Where it can't replace itself (a Debian package,
// a folder it may not write to), it says so and links to the download.

/** Set only in the builds that try out updating (scripts/try-update.mjs). */
declare const __UPDATE_FROM__: string
const TRYING = __UPDATE_FROM__

const HOUR = 60 * 60 * 1000
const EVERY = 4 * HOUR

interface Stored {
  off?: boolean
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
    // It only means being told again.
  }
}

/** The newest release seen, and what puts it in place once it is here. */
let found: { version: string; install: ((restart: boolean) => void) | null } | null = null
let asking = false
let restart = false

const news = (): NewVersion | null =>
  (found && found.version !== load().skipped ? { version: found.version, current: app.getVersion(), ready: !!found.install } : null)

async function newest(): Promise<Release | null> {
  const res = await net.fetch(TRYING ? `${TRYING}/releases.json` : RELEASES_API, { signal: AbortSignal.timeout(20_000), credentials: 'omit' })
  const release = res.ok ? newestRelease(await res.json()) : null
  return release && isNewer(release.version, app.getVersion()) ? release : null
}

async function ask() {
  if (asking || load().off) return
  asking = true
  try {
    const release = await newest()
    if (!release || (found?.version === release.version && found.install)) return
    const update = updateFrom(release, installed(), TRYING || undefined)
    const install = update && (await prepare(update).catch((err) => {
      console.warn('No update this time:', err instanceof Error ? err.message : err)
      return null
    }))
    found = { version: release.version, install }
    const said = news()
    if (said) emit('version:found', said)
  } catch {
    // Offline, most likely. It asks again in a few hours.
  } finally {
    asking = false
  }
}

export const staysCurrent = () => !load().off
export const setStaysCurrent = (on: boolean) => {
  save({ off: !on })
  if (on) void ask()
  // What was fetched stays out, too.
  else found = null
}
export const openDownloads = () => void shell.openExternal(RELEASES_URL)

export function watchForNewVersion() {
  if (!app.isPackaged) return
  try { clearUpdates() } catch { /* tidied up next time */ }
  setTimeout(ask, TRYING ? 500 : 10_000)
  setInterval(ask, EVERY)
  app.on('will-quit', () => {
    try {
      found?.install?.(restart)
    } catch (err) {
      console.warn('The new version could not be put in:', err instanceof Error ? err.message : err)
    }
  })
}

handle('version:new', news)
handle('version:get', openDownloads)
handle('version:skip', () => save({ skipped: found?.version }))
handle('version:restart', () => {
  restart = true
  app.quit()
  // The musician may decide to stay, to save a song first.
  setTimeout(() => { restart = false }, 10_000)
})
