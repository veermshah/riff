import { app } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const HOME_ADDRESS = 'http://127.0.0.1:8001'

interface Config {
  address: string
  folder: string | null
}

const file = () => join(app.getPath('userData'), 'backing.json')
let cached: Config | null = null

export function config(): Config {
  if (cached) return cached
  let raw: Partial<Record<keyof Config, unknown>> = {}
  try {
    raw = JSON.parse(readFileSync(file(), 'utf8')) as typeof raw
  } catch {
    /* nothing saved yet */
  }
  cached = {
    address: (typeof raw.address === 'string' && cleanAddress(raw.address)) || HOME_ADDRESS,
    folder: typeof raw.folder === 'string' && raw.folder ? raw.folder : null
  }
  return cached
}

export function saveConfig(patch: Partial<Config>) {
  cached = { ...config(), ...patch }
  writeFileSync(file(), JSON.stringify(cached, null, 2))
}

/** "192.168.1.20:8001" and "http://localhost:8001/" become an address without a path, junk becomes null. */
export function cleanAddress(raw: string): string | null {
  const text = raw.trim()
  if (!text || text.length > 200) return null
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`)
    if (url.username || url.password || !url.hostname) return null
    return url.origin
  } catch {
    return null
  }
}

/** Only this computer. */
export const isHere = (address: string) => /^(127(\.\d+){3}|localhost|\[::1\])$/.test(new URL(address).hostname)
