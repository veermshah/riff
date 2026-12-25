import type { Note } from './song'

// How a part is played, apart from what it plays. The notes stay exactly on
// the grid, so they are easy to edit; this moves them by milliseconds and
// touches when they sound, the same way every time.

export interface Feel {
  /** 0 (a machine) to 1 (a loose player): small differences in timing and touch. */
  loose: number
  /** -1 (pushes ahead) to 1 (lays back behind the beat). */
  late: number
  /** -1 (soft touch) to 1 (digs in). */
  force: number
}

export const STRAIGHT: Feel = { loose: 0, late: 0, force: 0 }

/** Seconds at the far ends. More than this stops sounding like feel and starts sounding wrong. */
const LOOSE = 0.014
const LATE = 0.028

const limit = (v: unknown, lo: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(lo, v)) : 0)

export function normalizeFeel(raw: unknown): Partial<Feel> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const f: Feel = { loose: limit(r.loose, 0), late: limit(r.late, -1), force: limit(r.force, -1) }
  const kept = Object.entries(f).filter(([, v]) => v !== 0)
  return kept.length ? Object.fromEntries(kept) : undefined
}

/** A number from -1 to 1 that is always the same for the same place, mostly near the middle. */
function chance(...from: (string | number)[]): number {
  let h = 2166136261
  for (const c of from.join('|')) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  const next = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return ((h ^= h >>> 16) >>> 0) / 2147483648 - 1
  }
  return (next() + next()) / 2
}

export interface Hit {
  note: Note
  /** Seconds after its place on the grid; before it when negative. */
  shift: number
}

/** The hits a note makes: usually one, several for a roll. `step` is a step in seconds. */
export function played(note: Note, part: string, feel: Partial<Feel> | undefined, step: number): Hit[] {
  const { loose, late, force } = { ...STRAIGHT, ...feel }
  // A chord is one movement of the hand: its notes share most of their timing.
  const hand = chance(part, note.start)
  const finger = chance(part, note.start, note.pitch)
  const shift = late * LATE + loose * LOOSE * (hand * 0.7 + finger * 0.3)
  // Harder playing lifts the quiet notes too, softer playing thins out the loud ones.
  const touch = Math.min(1, Math.max(0.05, note.velocity ** (1 - force * 0.45) * (1 + force * 0.12) + loose * 0.09 * chance(note.pitch, note.start, part)))
  const n = note.roll ?? 1
  if (n === 1) return [{ note: touch === note.velocity ? note : { ...note, velocity: touch }, shift }]
  const length = note.length / n
  return Array.from({ length: n }, (_, i) => ({
    // Rolls swell into what comes next.
    note: { ...note, length, velocity: Math.max(0.05, touch * (0.62 + (0.38 * (i + 1)) / n)), roll: undefined },
    shift: shift + i * length * step
  }))
}
