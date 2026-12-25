import type { AiProvider, Settings } from './ipc'
import type { AiModel } from './openai'

// Signing in with ChatGPT, desktop only. The main process does the talking and
// keeps the tokens; the page only learns which account is connected.

/** Who wrote something, as it is credited in the song. */
export const AI_NAMES: Record<AiProvider, string> = { anthropic: 'Claude', chatgpt: 'ChatGPT' }

export const USAGE_URL = 'https://chatgpt.com/settings/usage'

/** A ChatGPT account that has allowed Riff before, so signing in again is quick. */
export interface ChatGptAccount {
  id: string
  email: string
}

export type SignInResult =
  /** `first` asks the page to explain once that the musician's plan is being used. */
  | { ok: true; first: boolean }
  /** No error to show when the musician stopped it themselves. */
  | { ok: false; error: string }

declare module './desktop' {
  interface DesktopCalls {
    /** Opens the browser and waits for the musician. Give an account's id to sign in to that one again. */
    'chatgpt:signIn'(account?: string): SignInResult
    'chatgpt:cancel'(): void
    /** `confirmed` is false when OpenAI couldn't be told, so its side of the sign-in may live on. */
    'chatgpt:signOut'(): { confirmed: boolean }
    'chatgpt:models'(): { ok: true; models: AiModel[] } | { ok: false; error: string }
  }
  interface DesktopEvents {
    'ai:settings': Settings
    /** A ChatGPT usage limit stopped a request. */
    'ai:limit': null
  }
}
