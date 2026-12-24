import { useCallback, useSyncExternalStore } from 'react'

// Work an AI does for one song, and what came of it. It outlives the screen it
// was asked on: leave the tab or open another song, and the result is waiting
// where it belongs when you come back.

export interface SongJob<T> {
  busy: boolean
  error: string
  result: T | null
}

const IDLE: SongJob<never> = { busy: false, error: '', result: null }
const jobs = new Map<string, SongJob<unknown>>()
const turns = new Map<string, number>()
const listeners = new Set<() => void>()

const put = (key: string, job: SongJob<unknown>) => {
  jobs.set(key, job)
  listeners.forEach((l) => l())
}
const subscribe = (cb: () => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useSongJob<T>(name: string, song: string) {
  const key = `${name}:${song}`
  const job = useSyncExternalStore(subscribe, () => (jobs.get(key) ?? IDLE) as SongJob<T>)

  /** Run something; an older run for the same song no longer counts. A result that was there stays until the new one arrives. */
  const run = useCallback(async (work: () => Promise<{ ok: true; result: T } | { ok: false; error: string }>) => {
    const turn = (turns.get(key) ?? 0) + 1
    turns.set(key, turn)
    const before = jobs.get(key)?.result ?? null
    put(key, { busy: true, error: '', result: before })
    const res = await work().catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }))
    if (turns.get(key) !== turn) return
    // What was there may have been edited while waiting.
    const now = jobs.get(key)?.result ?? null
    put(key, res.ok ? { busy: false, error: '', result: res.result } : { busy: false, error: res.error === 'Cancelled.' ? '' : res.error, result: now })
  }, [key])

  const set = useCallback((result: T | null) => put(key, { ...(jobs.get(key) ?? IDLE), error: '', result }), [key])

  return { ...job, run, set }
}
