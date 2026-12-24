import { clamp, num } from './song'

/** How the finished mix is brought up to release level. Saved with the song. */
export interface MasterSettings {
  /** LUFS. Spotify, YouTube and others play at -14. */
  target: number
  /** Highest true peak, dBTP. */
  ceiling: number
}

export const DEFAULT_MASTER: MasterSettings = { target: -14, ceiling: -1 }

export function normalizeMaster(raw: unknown): MasterSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  return { target: clamp(num(r.target, -14), -24, -6), ceiling: clamp(num(r.ceiling, -1), -6, 0) }
}
