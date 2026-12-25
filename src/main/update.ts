import { app, net } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, chmodSync, constants, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { Update } from '@shared/update'

// Fetches a new version while the musician works and puts it in when Riff
// closes. Until then nothing about the running app changes. Whatever goes
// wrong, the version that is there stays, and the window links to the download.

const run = promisify(execFile)

/** The .app this Riff runs from, when it is somewhere it can be replaced. */
function bundle(): string | null {
  const at = process.execPath.indexOf('.app/Contents/MacOS/')
  if (at < 0) return null
  const path = process.execPath.slice(0, at + 4)
  // Opened straight from the download, macOS runs a hidden copy that can't be written to.
  if (path.includes('/AppTranslocation/') || path.startsWith('/Volumes/')) return null
  return writable(dirname(path)) && writable(path) ? path : null
}

const writable = (path: string) => {
  try {
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

const appImage = () => (process.env.APPIMAGE && writable(process.env.APPIMAGE) && writable(dirname(process.env.APPIMAGE)) ? process.env.APPIMAGE : undefined)

export const installed = () => ({ platform: process.platform, arch: process.arch, appImage: appImage(), translated: app.runningUnderARM64Translation })

const folder = () => join(app.getPath('userData'), 'update')

/** Where the new version waits, beside what it will replace, so that swapping them is one instant move. */
const staged = (target: string) => join(dirname(target), `.${basename(target)}-new`)

/** Everything left over from an update that is done or was given up. */
export function clearUpdates() {
  const waiting = [bundle(), appImage()].filter((x): x is string => !!x).flatMap((x) => [staged(x), `${staged(x)}-old`])
  for (const path of [folder(), ...waiting]) rmSync(path, { recursive: true, force: true })
}

async function digestOf(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const piece of createReadStream(path)) hash.update(piece as Buffer)
  return hash.digest('hex')
}

/** Download, check, and lay ready. Resolves to what puts it in place, or null when that can't be done here. */
export async function prepare(update: Update): Promise<((restart: boolean) => void) | null> {
  const app_ = process.platform === 'darwin' ? bundle() : null
  const image = appImage()
  if (process.platform === 'darwin' && !app_) return null
  mkdirSync(folder(), { recursive: true, mode: 0o700 })
  const file = join(folder(), `${update.version}-${update.file}`)
  for (const old of readdirSync(folder())) if (join(folder(), old) !== file) rmSync(join(folder(), old), { recursive: true, force: true })
  if (!existsSync(file) || (await digestOf(file)) !== update.digest) await download(update, file)

  if (process.platform === 'win32') {
    return (restart) => {
      // The installer waits for Riff to be gone, then works without a window.
      spawn(file, ['--updated', '/S', ...(restart ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
    }
  }
  if (app_) {
    const next = staged(app_)
    rmSync(next, { recursive: true, force: true })
    await run('/usr/bin/ditto', ['-x', '-k', file, next])
    const fresh = join(next, 'Riff.app')
    // The seal has to be whole, or an Apple chip won't open it.
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh])
    return (restart) => {
      const old = `${next}-old`
      renameSync(app_, old)
      try {
        renameSync(fresh, app_)
      } catch (err) {
        renameSync(old, app_)
        throw err
      }
      if (restart) app.relaunch()
    }
  }
  if (image) {
    const next = staged(image)
    await pipeline(createReadStream(file), createWriteStream(next))
    chmodSync(next, 0o755)
    return (restart) => {
      renameSync(next, image)
      if (!restart) return
      // With the options it was started with, which some systems need, but not the song: that opens again by itself.
      const options = process.argv.slice(1).filter((a) => a.startsWith('--'))
      // Electron's own way to start again runs from inside the image, which is gone as soon as Riff is.
      spawn('/bin/sh', ['-c', 'while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; exec "$@"', String(process.pid), image, ...options], { detached: true, stdio: 'ignore', cwd: homedir() })
        .on('error', () => {}).unref()
    }
  }
  return null
}

async function download({ url, size, digest }: Update, to: string) {
  const res = await net.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(60 * 60 * 1000) })
  if (!res.ok || !res.body) throw new Error(`The new version could not be fetched (${res.status}).`)
  const hash = createHash('sha256')
  let got = 0
  const check = new Transform({
    transform(piece: Buffer, _enc, done) {
      got += piece.length
      hash.update(piece)
      done(got > size ? new Error('The new version is bigger than it should be.') : null, piece)
    }
  })
  const part = `${to}.part`
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), check, createWriteStream(part, { mode: 0o600 }))
  if (got !== size || hash.digest('hex') !== digest) {
    rmSync(part, { force: true })
    throw new Error('The new version is not the file that was released.')
  }
  renameSync(part, to)
}
