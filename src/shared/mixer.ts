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
  /** Louder or quieter before anything else, dB. For takes that were recorded too softly. */
  gain: number
  /** Noise gate: 0 (off) to 1 (only loud singing gets through) */
  gate: number
  /** De-esser: 0 (off) to 1 (strong) */
  deess: number
  /** Low-pass corner in Hz; 0 is off. */
  highCut: number
  /** Saturation: 0 (clean) through warm to 1 (dirty) */
  drive: number
  /** Spread to both sides with a slow chorus, 0..1 */
  width: number
  /** Worn tape: pitch that drifts and a duller top, 0..1 */
  tape: number
  /** Steps back each time the kick hits: 0 (off) to 1 (pumping) */
  duck: number
}

export const FLAT: ChannelMix = { pan: 0, lowCut: 0, low: 0, mid: 0, high: 0, comp: 0, reverb: 0, delay: 0, gain: 0, gate: 0, deess: 0, highCut: 0, drive: 0, width: 0, tape: 0, duck: 0 }

const LIMITS: Record<keyof ChannelMix, [number, number]> = {
  pan: [-1, 1], lowCut: [0, 400], low: [-15, 15], mid: [-15, 15], high: [-15, 15], comp: [0, 1], reverb: [0, 1], delay: [0, 1],
  gain: [-12, 24], gate: [0, 1], deess: [0, 1], highCut: [0, 20000],
  drive: [0, 1], width: [0, 1], tape: [0, 1], duck: [0, 1]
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

/** Reverb that instruments come with, where a dry one would sound unfinished. */
const ROOM: Readonly<Record<string, number>> = {
  pad: 1, 'dark-pad': 0.4, 'chamber-strings': 0.35, 'glass-bells': 0.3, 'warm-poly': 0.2, 'soft-lead': 0.2,
  'studio-piano': 0.15, 'felt-piano': 0.15, 'indie-guitar': 0.15, 'folk-guitar': 0.12, rhodes: 0.12, 'crunch-guitar': 0.1
}

/** The full settings of an instrument. */
export const partMix = (p: { instrument: string; mix?: Partial<ChannelMix> }): ChannelMix => ({ ...FLAT, reverb: ROOM[p.instrument] ?? 0, ...p.mix })

/** The full settings of an audio lane; voices get a little room so they sit in the mix. */
export const laneMix = (l: { kind: 'vocal' | 'music'; mix?: Partial<ChannelMix> }): ChannelMix => ({ ...FLAT, reverb: l.kind === 'vocal' ? 0.5 : 0, ...l.mix })

export interface VocalPreset {
  id: string
  name: string
  text: string
  mix: Partial<ChannelMix>
}

/** Ready-made sounds for a voice. Level and noise gate are fitted to the recording separately (dsp/fitVoice.ts). */
export const VOCAL_PRESETS: VocalPreset[] = [
  { id: 'clean', name: 'Clean', text: 'Your voice as it is, tidied up: rumble gone, S sounds softened, level a little steadier.',
    mix: { lowCut: 90, low: 0, mid: 0, high: 1.5, highCut: 0, comp: 0.35, deess: 0.35, reverb: 0.25, delay: 0 } },
  { id: 'warm', name: 'Warm', text: 'Fuller and softer. Good for ballads and thin microphones.',
    mix: { lowCut: 75, low: 3, mid: -1.5, high: -1, highCut: 0, comp: 0.45, deess: 0.3, reverb: 0.4, delay: 0 } },
  { id: 'pop', name: 'Bright pop', text: 'Up front and airy, with a touch of echo. Sits on top of a busy beat.',
    mix: { lowCut: 110, low: -2, mid: 0.5, high: 5, highCut: 0, comp: 0.65, deess: 0.65, reverb: 0.4, delay: 0.18 } },
  { id: 'intimate', name: 'Intimate', text: 'Close to the ear and nearly dry, with every breath. For quiet songs and spoken parts.',
    mix: { lowCut: 65, low: 2, mid: 0, high: 3, highCut: 0, comp: 0.7, deess: 0.55, reverb: 0.1, delay: 0 } },
  { id: 'telephone', name: 'Telephone', text: 'Small and far away, as if down a phone line. For an intro or an answering line.',
    mix: { lowCut: 400, low: -12, mid: 7, high: -4, highCut: 3000, comp: 0.75, deess: 0, reverb: 0.12, delay: 0 } }
]

/** The preset a channel is set to, if its sound hasn't been changed since. */
export const presetOf = (mix: ChannelMix) => VOCAL_PRESETS.find((p) => (Object.keys(p.mix) as (keyof ChannelMix)[]).every((k) => Math.abs(mix[k] - p.mix[k]!) < 1e-6))
