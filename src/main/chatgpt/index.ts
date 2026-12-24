import { BrowserWindow } from 'electron'
import { listModels } from '@shared/openai'
import type { SignInResult } from '@shared/chatgpt'
import { emit, handle } from '../desktop'
import { publicSettings, updateSettings } from '../settings'
import { AuthError } from './oauth'
import { accounts, at, cancelSignIn, connect, disconnect, onChange, token } from './session'

const tellPage = () => emit('ai:settings', publicSettings())
onChange(tellPage)

async function models() {
  const access = await token()
  if (!access.ok) throw new Error(access.error)
  const list = await listModels(access.token, at.api, at.fetch)
  // Keep the musician's choice while their plan has it; otherwise take the one OpenAI puts first.
  if (list.length && !list.some((m) => m.id === publicSettings().models.chatgpt)) {
    updateSettings({ ai: 'chatgpt', model: list[0].id })
    tellPage()
  }
  return list
}

handle('chatgpt:signIn', async (account): Promise<SignInResult> => {
  try {
    const { first } = await connect(typeof account === 'string' ? account : undefined)
    updateSettings({ ai: 'chatgpt' })
    await models().catch(() => {})
    tellPage()
    BrowserWindow.getAllWindows()[0]?.focus()
    return { ok: true, first }
  } catch (err) {
    return { ok: false, error: err instanceof AuthError ? err.message : 'Something went wrong while signing in. Try again.' }
  }
})

handle('chatgpt:cancel', () => cancelSignIn())

handle('chatgpt:signOut', async () => {
  const done = disconnect()
  // Signing out on purpose leaves the key, if there is one, to write with.
  if (publicSettings().hasKey) updateSettings({ ai: 'anthropic' })
  tellPage()
  return done
})

handle('chatgpt:models', async () => {
  if (!accounts().account) return { ok: false, error: 'Sign in to ChatGPT first.' }
  try {
    return { ok: true, models: await models() }
  } catch (err) {
    return { ok: false, error: err instanceof Error && !err.message.startsWith('net::') ? err.message : "Couldn't reach ChatGPT to see which models you can use." }
  }
})
