import type { Category } from '@shared/instruments'
import { instrumentDef } from '@shared/instruments'

/** The inks everything is printed in: three plates on one paper, and what they make where they overlap. */
export const INK = {
  paper: '#f3efe6',
  pink: '#ff48b0',
  blue: '#0a6db3',
  yellow: '#ffbe14',
  /** Pink over blue. */
  purple: '#4a2c92',
  /** Pink over yellow. */
  red: '#fa5434',
  /** Blue over yellow. */
  green: '#12805c'
}

// A part's colour on the blue plate (the arrangement), and on bare paper (the start screen's reel).
const ON_BLUE: Record<Category, string> = {
  Drums: INK.pink,
  Bass: INK.paper,
  Keys: INK.yellow,
  Organ: '#ff9f5a',
  Mallets: '#bfe4f8',
  Guitar: '#ff8a66',
  Strings: '#ffb3dc',
  Brass: '#ffd978',
  Woodwinds: '#a5e3c8',
  Voices: '#ffcbe6',
  Synths: '#d8c4f8',
  World: '#c4e79a'
}

const ON_PAPER: Record<Category, string> = {
  Drums: INK.pink,
  Bass: INK.blue,
  Keys: INK.yellow,
  Organ: INK.red,
  Mallets: INK.purple,
  Guitar: INK.red,
  Strings: INK.blue,
  Brass: INK.yellow,
  Woodwinds: INK.green,
  Voices: INK.pink,
  Synths: INK.purple,
  World: INK.green
}

export const colorFor = (id: string) => ON_BLUE[instrumentDef(id).category] ?? INK.paper
export const paperColorFor = (id: string) => ON_PAPER[instrumentDef(id).category] ?? INK.blue
