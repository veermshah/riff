import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_MODEL } from '@shared/composer'
import type { AiAuth, AiProvider, Settings, SettingsPatch } from '@shared/ipc'
import { accounts, at, token } from './chatgpt/session'
import { emit } from './desktop'

// Settings live in one file. Secrets in it are encrypted with the OS keychain
// when there is one.

interface Stored {
  apiKey?: string // base64 of safeStorage-encrypted bytes, or plain text if encryption is unavailable
  encrypted?: boolean
  model?: string
  /** Which AI to use when more than one is connected. */
  ai?: AiProvider
  chatgptModel?: string
  /** Let the musician's own Claude app or Codex change the open song. */
  connector?: boolean
}

/** Used until OpenAI has said which models the account has. */
const CHATGPT_MODEL = 'gpt-6.2-sol'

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

export const connectorWanted = () => load().connector === true
export const wantConnector = (on: boolean) => save({ ...load(), connector: on })

export function publicSettings(): Settings {
  const s = load()
  const hasKey = !!apiKey()
  const chatgpt = accounts()
  const ready: AiProvider[] = [...(chatgpt.account ? ['chatgpt' as const] : []), ...(hasKey ? ['anthropic' as const] : [])]
  // When a ChatGPT sign-in ends by itself, don't quietly start spending on the key instead: let the musician choose.
  const ai = ready.find((x) => x === s.ai) ?? (s.ai === 'chatgpt' ? null : ready[0] ?? null)
  return {
    ai,
    models: { anthropic: s.model || DEFAULT_MODEL, chatgpt: s.chatgptModel || CHATGPT_MODEL },
    hasKey,
    chatgpt
  }
}

export function aiAuth(): AiAuth | null {
  const { ai, models } = publicSettings()
  if (ai === 'chatgpt') return { provider: ai, model: models[ai], token, onLimit: () => emit('ai:limit', null), base: at.api, fetch: at.fetch }
  const key = ai === 'anthropic' ? apiKey() : null
  return key ? { provider: 'anthropic', apiKey: key, model: models.anthropic } : null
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
      // Whatever was connected last is what the musician means to use.
      s.ai = 'anthropic'
    }
  }
  if (patch.ai === 'anthropic' || patch.ai === 'chatgpt') s.ai = patch.ai
  if (typeof patch.model === 'string') {
    const model = patch.model.trim().slice(0, 100)
    if ((patch.ai ?? publicSettings().ai) === 'chatgpt') s.chatgptModel = model
    else s.model = model || DEFAULT_MODEL
  }
  save(s)
  return publicSettings()
}
