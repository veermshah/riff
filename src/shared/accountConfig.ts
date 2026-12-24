// Where accounts live. These are public addresses, not secrets: what protects
// each musician's songs is the sign-in and the rules in db/schema.sql.
// Running your own copy of Riff? Put your Neon project's two URLs here, or leave
// both empty to build Riff without accounts.

export interface AccountConfig {
  /** Neon Auth base URL. */
  authUrl: string
  /** Neon Data API URL. */
  dataUrl: string
  /** An address on Neon Auth's trusted domains list. The desktop app signs in under this name. */
  origin: string
}

export const ACCOUNT: AccountConfig = {
  authUrl: 'https://ep-frosty-frog-blnsfg01.neonauth.c-17.us-east-1.aws.neon.tech/neondb/auth',
  dataUrl: 'https://ep-frosty-frog-blnsfg01.apirest.c-17.us-east-1.aws.neon.tech/neondb/rest/v1',
  origin: 'https://riff-studio-one.vercel.app'
}

export const accountsOn = (c: AccountConfig = ACCOUNT) => !!(c.authUrl && c.dataUrl)

/** The hosts the web page has to be allowed to talk to. */
export const accountHosts = (c: AccountConfig = ACCOUNT) => (accountsOn(c) ? [...new Set([c.authUrl, c.dataUrl].map((u) => new URL(u).origin))].join(' ') : '')
