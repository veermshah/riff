import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** Everyone, signed-in users, users, guests, anonymous, and anybody at this computer or over the network. */
const OTHERS = /;(WD|AU|BU|BG|AN|IU|NU)(;[^)]*)?\)/

/** Whether other people who use this computer are kept out of a file or folder. */
export function onlyMine(path: string): boolean {
  if (process.platform !== 'win32') return (statSync(path).mode & 0o077) === 0
  // Windows has no permission bits: who may do what is in the access list.
  const dir = mkdtempSync(join(tmpdir(), 'riff-acl-'))
  try {
    execFileSync('icacls', [resolve(path), '/save', join(dir, 'acl')], { stdio: 'pipe' })
    const list = readFileSync(join(dir, 'acl'), 'utf16le')
    if (!list.includes('D:') || !list.includes('(A;')) throw new Error(`No access list for ${path}: ${list}`)
    return !OTHERS.test(list)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
