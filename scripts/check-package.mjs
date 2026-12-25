// Looks inside the apps in release/ and fails if something is there that
// shouldn't be: sources, tests, node_modules, a second copy of a big file, or
// a program that expects a package nobody shipped. Run by `npm run pack`.

import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { builtinModules } from 'node:module'

const release = resolve('release')
const problems = []
const need = (ok, message) => { if (!ok) problems.push(message) }

/** The files in an asar, as [path, size, offset]. */
function listAsar(file) {
  const fd = openSync(file, 'r')
  const read = (length, position) => {
    const b = Buffer.alloc(length)
    readSync(fd, b, 0, length, position)
    return b
  }
  const sizes = read(16, 0)
  const { files } = JSON.parse(read(sizes.readUInt32LE(12), 16).toString('utf8'))
  const base = 8 + sizes.readUInt32LE(4)
  const out = []
  const walk = (dir, at) => {
    for (const [name, f] of Object.entries(dir)) {
      if (f.files) walk(f.files, `${at}${name}/`)
      else out.push({ path: at + name, size: f.size, text: () => read(f.size, base + Number(f.offset)).toString('utf8') })
    }
  }
  walk(files, '')
  return { files: out, close: () => closeSync(fd) }
}

/** Where each packed app keeps its resources: beside the program, or inside Riff.app. */
const folders = (existsSync(release) ? readdirSync(release) : []).flatMap((name) => [
  join(release, name, 'resources'), join(release, name, 'Riff.app/Contents/Resources')
]).filter((dir) => existsSync(join(dir, 'app.asar')))
need(folders.length > 0, 'There is no packed app in release/. Run npm run pack.')

for (const dir of folders) {
  const where = dir.slice(release.length + 1)
  const asar = listAsar(join(dir, 'app.asar'))
  const paths = asar.files.map((f) => f.path)

  for (const path of paths) {
    need(path === 'package.json' || /^out\/(main|preload|renderer)\//.test(path), `${where}: ${path} should not be in the app`)
    need(!/\.(ts|tsx|map|sql|env|pem|key)$|node_modules|\.test\./.test(path), `${where}: ${path} should not be in the app`)
  }
  for (const wanted of ['out/main/index.js', 'out/preload/index.cjs', 'out/renderer/index.html', 'package.json']) need(paths.includes(wanted), `${where}: ${wanted} is missing`)
  need(paths.filter((p) => p.endsWith('.wasm')).length === 1, `${where}: expected one .wasm file, found ${paths.filter((p) => p.endsWith('.wasm')).join(', ') || 'none'}`)
  for (const file of ['LICENSE.txt', 'third-party-notices.txt']) need(existsSync(join(dir, file)), `${where}: ${file} is missing`)

  // Builds that try out updating look for new versions on this computer. They must never be released.
  need(!asar.files.some((f) => /^out\/main\/.*\.m?js$/.test(f.path) && /TRYING = "http/.test(f.text())), `${where}: this build updates itself from the computer it was tried on`)

  // The main process has no node_modules to fall back on.
  for (const f of asar.files.filter((f) => /^out\/main\/.*\.m?js$/.test(f.path))) {
    for (const [, name] of f.text().matchAll(/^\s*import\s(?:[^'"\n]*\sfrom\s)?["']([^'"\n]+)["'];?$/gm)) {
      const known = name === 'electron' || name.startsWith('.') || name.startsWith('node:') || builtinModules.includes(name)
      need(known, `${where}: ${f.path} needs the package ${name}, which isn't in the app`)
    }
  }
  asar.close()
  console.log(`${where}: ${paths.length} files, app.asar ${(statSync(join(dir, 'app.asar')).size / 1e6).toFixed(1)} MB`)
}

for (const name of existsSync(release) ? readdirSync(release) : []) {
  if (/^Riff-.*\.(dmg|zip|exe|AppImage|deb)$/.test(name)) console.log(`${name}: ${(statSync(join(release, name)).size / 1e6).toFixed(1)} MB`)
}
if (problems.length) {
  console.error(problems.slice(0, 40).join('\n'))
  process.exit(1)
}
