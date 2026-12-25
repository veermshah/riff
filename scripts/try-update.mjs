// Does Riff really keep itself up to date? Builds two versions, installs the
// old one the way people do, offers it the new one from this computer, and
// checks that the new one takes its place, opens again and still has the song.
//
//   RIFF_UPDATE_FROM=http://127.0.0.1:4390 node scripts/try-update.mjs
//
// These builds look for updates on this computer instead of on GitHub, so they
// are never released: scripts/check-package.mjs refuses them.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openApp, until, wait } from './open-app.mjs'

const from = process.env.RIFF_UPDATE_FROM
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(from ?? '')) throw new Error('Set RIFF_UPDATE_FROM to an address on this computer.')
const [OLD, NEW] = ['0.0.1', '0.0.2']
const { platform, arch } = process
const kind = { darwin: ['--mac', 'zip'], win32: ['--win', 'nsis'], linux: ['--linux', 'AppImage'] }[platform]
const file = { darwin: `Riff-mac-${arch}.zip`, win32: `Riff-windows-${arch}.exe`, linux: 'Riff-linux-x64.AppImage' }[platform]
const windows = platform === 'win32'
const sh = (program, args, options = {}) => execFileSync(program, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', shell: windows && program === 'npx', maxBuffer: 1 << 26, ...options })
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const say = (...m) => console.log(new Date().toISOString().slice(11, 19), ...m)

const out = (version) => resolve('release-try', version)
if (!process.argv.includes('--built')) {
  rmSync('release-try', { recursive: true, force: true })
  sh('npx', ['electron-vite', 'build'])
  for (const version of [OLD, NEW]) {
    sh('npx', ['electron-builder', ...kind, `--${arch}`, '--publish', 'never', `-c.extraMetadata.version=${version}`, `-c.directories.output=release-try/${version}`])
    say('built', version)
  }
}

const fresh = join(out(NEW), file)
const digest = sha(fresh)
let fetched = 0
const server = createServer((req, res) => {
  if (req.url === '/releases.json') return res.end(JSON.stringify([{ tag_name: `v${NEW}`, assets: [{ name: file, size: statSync(fresh).size, digest: `sha256:${digest}` }] }]))
  if (req.url !== `/releases/download/v${NEW}/${file}`) return res.writeHead(404).end()
  fetched++
  createReadStream(fresh).pipe(res)
})
await new Promise((r) => server.listen(+new URL(from).port, '127.0.0.1', r))

/** Install the old version; gives the program to open. */
function install() {
  if (platform === 'darwin') {
    rmSync('/Applications/Riff.app', { recursive: true, force: true })
    sh('/usr/bin/ditto', ['-x', '-k', join(out(OLD), file), '/Applications'])
    return '/Applications/Riff.app/Contents/MacOS/Riff'
  }
  if (windows) {
    sh(join(out(OLD), file), ['/S'])
    const places = ['riff', 'Riff'].map((n) => join(process.env.LOCALAPPDATA, 'Programs', n, 'Riff.exe'))
    return places.find(existsSync) ?? places[0]
  }
  const home = mkdtempSync(join(tmpdir(), 'riff-home-'))
  mkdirSync(join(home, 'Apps'))
  const image = join(home, 'Apps', file)
  copyFileSync(join(out(OLD), file), image)
  chmodSync(image, 0o755)
  return image
}

const program = install()
const version = () => {
  if (platform === 'darwin') return sh('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '/Applications/Riff.app/Contents/Info.plist']).trim()
  if (windows) return sh('powershell', ['-NoProfile', '-Command', `(Get-Item '${program}').VersionInfo.ProductVersion`]).trim().replace(/^(\d+\.\d+\.\d+)\.0$/, '$1')
  return sha(program) === digest ? NEW : OLD
}
const running = () => {
  try {
    return windows
      ? /Riff\.exe/i.test(sh('tasklist', ['/FI', 'IMAGENAME eq Riff.exe']))
      : !!sh('pgrep', ['-f', platform === 'darwin' ? '/Applications/Riff.app/Contents/MacOS/Riff' : 'riff-studio']).trim()
  } catch {
    return false
  }
}
const stopAll = () => {
  try {
    if (windows) sh('taskkill', ['/F', '/IM', 'Riff.exe', '/T'])
    else sh('pkill', ['-f', platform === 'darwin' ? '/Applications/Riff.app/Contents/MacOS/Riff' : 'riff-studio'])
  } catch { /* nothing was running */ }
}

let failed = false
try {
  if (version() !== OLD) throw new Error(`The old version is not installed: found ${version()}.`)
  const app = await openApp(program)
  say('opened', OLD, 'on', platform, arch)
  await app.evaluate("[...document.querySelectorAll('button')].find((b) => /Hear a demo/.test(b.textContent)).click()")
  await until('the notice', 120, () => app.evaluate("/is ready/.test(document.querySelector('.new-version')?.textContent ?? '')")).catch((err) => { throw new Error(`${err.message}\n${app.said().slice(-2500)}`) })
  if (version() !== OLD) throw new Error('It changed while Riff was still open.')
  say('fetched and ready, and the open app is untouched')
  await wait(1500)
  await app.evaluate("[...document.querySelectorAll('.new-version button')].find((b) => /Restart/.test(b.textContent)).click()").catch(() => {})
  await Promise.race([app.gone, wait(30_000).then(() => { throw new Error('Riff did not close.') })])
  await until('the new version', 90, async () => version() === NEW)
  await until('Riff to open again', 60, async () => running())
  say('updated to', version(), 'and open again by itself')
  await wait(4000)
  stopAll()
  await wait(3000)
  if (!existsSync(program)) throw new Error('The program is gone.')
  const again = await openApp(program, { data: app.data, port: 9346 })
  const song = await until('the song', 30, () => again.evaluate("(async () => { const db = await new Promise((r, no) => { const q = indexedDB.open('riff-library'); q.onsuccess = () => r(q.result); q.onerror = () => no(q.error) }); return new Promise((r) => { const q = db.transaction('songs').objectStore('songs').getAll(); q.onsuccess = () => r(q.result[0]?.project.title) }) })()"))
  const notice = await again.evaluate("document.querySelector('.new-version')?.textContent ?? ''")
  if (notice) throw new Error(`The new version still asks to be updated: ${notice}`)
  say(`the new version opened with "${song}" still there; fetched ${fetched} time(s)`)
} catch (err) {
  failed = true
  console.error(err.message)
} finally {
  stopAll()
  server.close()
}
process.exit(failed ? 1 : 0)
