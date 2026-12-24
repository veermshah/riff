import { gateAmount } from './gate'
import { rms, toDb } from './level'

/** Where the loud half of a sung line should sit, dB RMS. The presets are made for this level. */
const SUNG = -17

/**
 * How much to boost a recording, and where to set the noise gate, so a preset
 * sounds the same on a shy take and a loud one.
 */
export function fitVoice(pieces: { samples: Float32Array; sampleRate: number }[]): { gain: number; gate: number } {
  const levels: number[] = []
  for (const { samples, sampleRate } of pieces) {
    const win = Math.round(sampleRate * 0.05)
    for (let i = 0; i + win <= samples.length; i += win) {
      const db = toDb(rms(samples, i, i + win))
      // Pure digital silence says nothing about the room.
      if (db > -100) levels.push(db)
    }
  }
  if (levels.length < 10) return { gain: 0, gate: 0 }
  levels.sort((a, b) => a - b)
  const loud = levels[Math.floor(levels.length * 0.9)]
  const room = levels[Math.floor(levels.length * 0.08)]
  if (loud < -65) return { gain: 0, gate: 0 }
  const gain = Math.max(-12, Math.min(24, Math.round((SUNG - loud) * 2) / 2))
  // Without a clear gap between singing and room there is nothing to gate safely.
  const threshold = Math.min(room + 14, loud - 18) + gain
  const gate = loud - room < 26 ? 0 : Math.round(gateAmount(threshold) * 100) / 100
  return { gain, gate }
}
