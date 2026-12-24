import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_MODEL } from '@shared/composer'
import type { AiAuth, Settings, SettingsPatch } from '@shared/ipc'

// Settings live in one file. Secrets in it are encrypted with the OS keychain
// when there is one.

interface Stored {
  apiKey?: string // base64 of safeStorage-encrypted bytes, or plain text if encryption is unavailable
  encrypted?: boolean
  model?: string
}

const path = () => join(app.getPath('userData'), 'settings.json')

function load(): Stored {
  try {
    return existsSync(path()) ? JSON.parse(readFileSync(path(), 'utf8')) : {}
  } catch {
    return {}
  }
}

const save = (s: Stored) => writeFileSync(path(), JSON.stringify(s, null, 2), { mode: 0o600 })

function apiKey(): string | null {
  const s = load()
  if (s.apiKey) {
    try {
      return s.encrypted ? safeStorage.decryptString(Buffer.from(s.apiKey, 'base64')) : s.apiKey
    } catch {
      return null
    }
  }
  return process.env.ANTHROPIC_API_KEY || null
}

export const publicSettings = (): Settings => ({ hasApiKey: !!apiKey(), model: load().model || DEFAULT_MODEL })

export function aiAuth(): AiAuth | null {
  const key = apiKey()
  return key ? { provider: 'anthropic', apiKey: key, model: publicSettings().model } : null
}

export function updateSettings(patch: SettingsPatch): Settings {
  const s = load()
  if (typeof patch.apiKey === 'string') {
    const key = patch.apiKey.trim()
    delete s.apiKey
    delete s.encrypted
    if (key) {
      s.encrypted = safeStorage.isEncryptionAvailable()
      s.apiKey = s.encrypted ? safeStorage.encryptString(key).toString('base64') : key
    }
  }
  if (typeof patch.model === 'string') s.model = patch.model.trim() || DEFAULT_MODEL
  save(s)
  return publicSettings()
}
