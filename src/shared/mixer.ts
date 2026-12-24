// Per-channel tone, dynamics and effects. Only what differs from the defaults
// is stored, so old songs and untouched channels stay small.

export interface ChannelMix {
  /** -1 (left) to 1 (right) */
  pan: number
  /** High-pass corner in Hz; 0 is off. */
  lowCut: number
  /** dB */
  low: number
  mid: number
  high: number
  /** 0 (off) to 1 (heavy) */
  comp: number
  /** Effect sends, 0..1 */
  reverb: number
  delay: number
}

export const FLAT: ChannelMix = { pan: 0, lowCut: 0, low: 0, mid: 0, high: 0, comp: 0, reverb: 0, delay: 0 }

const LIMITS: Record<keyof ChannelMix, [number, number]> = {
  pan: [-1, 1], lowCut: [0, 400], low: [-15, 15], mid: [-15, 15], high: [-15, 15], comp: [0, 1], reverb: [0, 1], delay: [0, 1]
}

export function normalizeMix(raw: unknown): Partial<ChannelMix> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Partial<ChannelMix> = {}
  for (const k of Object.keys(LIMITS) as (keyof ChannelMix)[]) {
    const v = (raw as Record<string, unknown>)[k]
    if (typeof v !== 'number' || !Number.isFinite(v)) continue
    out[k] = Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], v))
  }
  return Object.keys(out).length ? out : undefined
}

/** The full settings of an instrument; pads come with a wash of reverb. */
export const partMix = (p: { instrument: string; mix?: Partial<ChannelMix> }): ChannelMix => ({ ...FLAT, reverb: p.instrument === 'pad' ? 1 : 0, ...p.mix })

/** The full settings of an audio lane; voices get a little room so they sit in the mix. */
export const laneMix = (l: { kind: 'vocal' | 'music'; mix?: Partial<ChannelMix> }): ChannelMix => ({ ...FLAT, reverb: l.kind === 'vocal' ? 0.5 : 0, ...l.mix })
