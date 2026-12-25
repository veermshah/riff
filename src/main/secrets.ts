import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Sign-ins and other secrets, one encrypted file each, readable only by this
// user on this computer. They are never sent to the page.

const path = (name: string) => join(app.getPath('userData'), 'secrets', `${name.replace(/[^\w-]/g, '')}.json`)

export function readSecret<T>(name: string): T | null {
  try {
    if (!existsSync(path(name))) return null
    const { encrypted, data } = JSON.parse(readFileSync(path(name), 'utf8')) as { encrypted: boolean; data: string }
    return JSON.parse(encrypted ? safeStorage.decryptString(Buffer.from(data, 'base64')) : data) as T
  } catch {
    return null
  }
}

/** Null forgets it. Without an OS keychain the file is only protected by its permissions. */
export function writeSecret(name: string, value: unknown) {
  mkdirSync(join(app.getPath('userData'), 'secrets'), { recursive: true, mode: 0o700 })
  const text = JSON.stringify(value)
  const encrypted = safeStorage.isEncryptionAvailable()
  const body = value === null ? '' : JSON.stringify({ encrypted, data: encrypted ? safeStorage.encryptString(text).toString('base64') : text })
  // Swapped in whole, so a crash can't leave half a file.
  writeFileSync(`${path(name)}.new`, body, { mode: 0o600 })
  renameSync(`${path(name)}.new`, path(name))
}
