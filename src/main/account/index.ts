import { net } from 'electron'
import { hostname } from 'node:os'
import { accountClient, answerAccount } from '@shared/account'
import { ACCOUNT, accountsOn } from '@shared/accountConfig'
import { handle } from '../desktop'
import { readSecret, writeSecret } from '../secrets'

// Riff's own account, for syncing songs. The session lives in one encrypted file
// and in this process; the page asks for things to be done and is told who is
// signed in, nothing more.

const SECRET = 'account'
/** Read once: every request needs it, and unlocking the keychain is slow. */
let cookie: string | null | undefined

const client = accountClient({
  config: ACCOUNT,
  // Chromium's network stack knows about the system's proxy and certificates.
  fetch: ((input: string, init?: RequestInit) => net.fetch(input, init)) as typeof fetch,
  jar: {
    get: () => (cookie ??= readSecret<{ cookie?: string }>(SECRET)?.cookie ?? null),
    set: (c) => {
      cookie = c
      writeSecret(SECRET, c === null ? null : { cookie: c })
    }
  }
})

handle('account:do', (what, args) => (accountsOn() ? answerAccount(client, what, args) : { ok: false, trouble: 'server', error: 'This copy of Riff has no accounts.' }))

/** "Annas-MacBook-Pro.local" -> "Annas MacBook Pro" */
handle('account:computer', () => hostname().replace(/\.(local|lan|home|localdomain)$/i, '').replace(/[-_]+/g, ' ').trim().slice(0, 40) || 'My computer')
