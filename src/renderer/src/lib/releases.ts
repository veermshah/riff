import { newestRelease, RELEASES_API, type Release } from '@shared/downloads'

/** `none` is certain: nothing has been released. `unknown` means GitHub couldn't be asked. */
export type Newest = Release | 'none' | 'unknown'

const KEY = 'riff.newestRelease'
let asked: Promise<Newest> | null = null

/** The newest desktop app. GitHub is asked once per visit and remembered until the tab closes. */
export function askForRelease(): Promise<Newest> {
  return (asked ??= (async () => {
    try {
      const kept = sessionStorage.getItem(KEY)
      if (kept) return JSON.parse(kept) as Newest
    } catch {
      // Storage blocked: ask.
    }
    const answer = await ask()
    try {
      sessionStorage.setItem(KEY, JSON.stringify(answer))
    } catch {
      // Remembered in this page only.
    }
    return answer
  })())
}

async function ask(): Promise<Newest> {
  try {
    const res = await fetch(RELEASES_API, { signal: AbortSignal.timeout(5000), credentials: 'omit', referrerPolicy: 'no-referrer' })
    return res.ok ? newestRelease(await res.json()) ?? 'none' : 'unknown'
  } catch {
    return 'unknown'
  }
}
