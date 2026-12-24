import { DRUM_SOUNDS } from './song'

/** How an AI writes a note: for structured answers and for the connector's tools. */
export const NOTE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pitch', 'start', 'length', 'velocity'],
  properties: {
    pitch: {
      type: 'string',
      description: `Pitch like "C4", "F#2", "Bb3". On drum kit tracks use one of: ${DRUM_SOUNDS.join(', ')}.`
    },
    start: { type: 'integer', description: '16th-note step from the start of the loop or section (0-based).' },
    length: { type: 'integer', description: 'Duration in 16th-note steps (>= 1).' },
    velocity: { type: 'number', description: 'Loudness 0.05 to 1.' }
  }
} as const
