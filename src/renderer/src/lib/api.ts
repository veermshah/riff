import { safeName } from '@shared/files'
import type { AiAuth, AiProgress, FileKind, PickedFile, RiffApi, Settings } from '@shared/ipc'

// In Electron the preload script exposes `window.riff`, backed by the main
// process. In a plain browser (the Vercel deployment) we provide the same API
// here: the visitor's key stays in their browser's localStorage and requests
// go straight from the browser to api.anthropic.com.

const KEY = 'riff.apiKey'
const MODEL = 'riff.model'
const DEFAULT_MODEL = 'claude-opus-5-6'

/** localStorage that shrugs when the browser blocks it. */
export const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  set(k: string, v: string | null) {
    try {
      if (v) localStorage.setItem(k, v)
      else localStorage.removeItem(k)
    } catch {
      /* storage blocked: settings just won't persist */
    }
  }
}

export function download(data: BlobPart, type: string, filename: string) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function createWebApi(): RiffApi {
  const listeners = new Set<(p: AiProgress) => void>()
  let sessionKey: string | null = null
  const getKey = () => store.get(KEY) ?? sessionKey
  const settings = (): Settings => ({
    ai: getKey() ? 'anthropic' : null,
    models: { anthropic: store.get(MODEL) || DEFAULT_MODEL, chatgpt: '' },
    hasKey: !!getKey(),
    chatgpt: { account: null, saved: [] }
  })
  const auth = async (): Promise<AiAuth | null> => {
    const apiKey = getKey()
    return apiKey ? { provider: 'anthropic', apiKey, model: settings().models.anthropic, browser: true } : null
  }
  // The AI code (and its SDK) is only downloaded once somebody uses it.
  let runner: Promise<import('@shared/aiJobs').AiRunner> | null = null
  const getRunner = () => (runner ??= import('@shared/aiJobs').then(({ AiRunner }) => new AiRunner(auth, (p) => listeners.forEach((l) => l(p)))))

  return {
    ai: async (job, req) => (await getRunner()).run(job, req),
    cancelAi: async (job) => (await getRunner()).cancel(job),
    onAiProgress(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    getSettings: async () => settings(),
    async updateSettings(patch) {
      if (patch.apiKey !== undefined) {
        sessionKey = patch.apiKey.trim() || null
        store.set(KEY, sessionKey)
      }
      if (patch.model !== undefined) store.set(MODEL, patch.model.trim() || null)
      return settings()
    },
    async saveFile(bytes, name, kind) {
      const file = `${safeName(name)}.${kind.ext[0]}`
      download(new Uint8Array(bytes), 'application/octet-stream', file)
      return file
    },
    openFile(kind: FileKind) {
      return new Promise<PickedFile | null>((resolve) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = kind.ext.map((x) => `.${x}`).join(',')
        input.onchange = async () => {
          const file = input.files?.[0]
          resolve(file ? { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) } : null)
        }
        input.oncancel = () => resolve(null)
        input.click()
      })
    }
  }
}

export const isDesktop = typeof window !== 'undefined' && !!window.riff
export const api: RiffApi = isDesktop ? window.riff : createWebApi()
