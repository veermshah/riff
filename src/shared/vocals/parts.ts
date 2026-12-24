// The extra voices that can be made from a singer's own recording (voices.ts).

export const VOICE_PARTS = ['double-left', 'double-right', 'third-up', 'third-down', 'fifth-up', 'fifth-down', 'octave-up', 'octave-down'] as const
export type VoicePart = (typeof VOICE_PARTS)[number]
export const MAX_VOICES = 4

export interface PartInfo {
  label: string
  /** Steps up or down the scale; doubles stay on the note. */
  degrees: number
  /** Semitones the size of the voice moves, so it reads as another singer. */
  size: number
  /** How late it comes in, ms. */
  late: number
  pan: number
  volume: number
}

export const PARTS: Record<VoicePart, PartInfo> = {
  'double-left': { label: 'Double, left', degrees: 0, size: -0.25, late: 13, pan: -0.8, volume: 0.45 },
  'double-right': { label: 'Double, right', degrees: 0, size: 0.25, late: 21, pan: 0.8, volume: 0.45 },
  'third-up': { label: 'Third above', degrees: 2, size: 0.4, late: 12, pan: 0.4, volume: 0.4 },
  'third-down': { label: 'Third below', degrees: -2, size: -0.4, late: 14, pan: -0.4, volume: 0.4 },
  'fifth-up': { label: 'Fifth above', degrees: 4, size: 0.6, late: 17, pan: -0.5, volume: 0.32 },
  'fifth-down': { label: 'Fifth below', degrees: -4, size: -0.6, late: 17, pan: 0.5, volume: 0.35 },
  'octave-up': { label: 'Octave above', degrees: 7, size: 0.8, late: 10, pan: 0.2, volume: 0.25 },
  'octave-down': { label: 'Octave below', degrees: -7, size: -0.8, late: 10, pan: -0.2, volume: 0.35 }
}
