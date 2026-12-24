import { clamp, num } from './song'

// The cover maker's settings, and the file rules covers have to meet.

export const COVER_SIZE = 3000
/** SoundOn's limit, the strictest one, with some room to spare. */
export const COVER_BYTES = 9.5e6

export interface Palette {
  id: string
  name: string
  paper: string
  /** The ink that carries the shadows and the words. */
  dark: string
  light: string
}

export const PALETTES: Palette[] = [
  { id: 'riff', name: 'Blue and pink', paper: '#f3efe6', dark: '#0a6db3', light: '#ff48b0' },
  { id: 'dusk', name: 'Purple and yellow', paper: '#f6ecd2', dark: '#4a2c92', light: '#ffbe14' },
  { id: 'coast', name: 'Teal and orange', paper: '#f7efdc', dark: '#00706f', light: '#ff7a3c' },
  { id: 'rose', name: 'Red and pale pink', paper: '#fbeee6', dark: '#b3202c', light: '#ff9fb8' },
  { id: 'night', name: 'Black and pink', paper: '#efe9dd', dark: '#20202a', light: '#ff48b0' },
  { id: 'field', name: 'Green and yellow', paper: '#f4f0dc', dark: '#17694a', light: '#ffc928' }
]

/** All bundled with the app, so a cover looks the same on every computer. */
export const FONTS = [
  { id: 'shrikhand', name: 'Swinging', css: "400 100px 'Shrikhand'", family: "'Shrikhand'", weight: 400, line: 1.04 },
  { id: 'anton', name: 'Tall', css: "400 100px 'Anton'", family: "'Anton'", weight: 400, line: 1.12 },
  { id: 'serif', name: 'Elegant', css: "400 100px 'DM Serif Display'", family: "'DM Serif Display'", weight: 400, line: 1.05 },
  { id: 'marker', name: 'Handwritten', css: "400 100px 'Permanent Marker'", family: "'Permanent Marker'", weight: 400, line: 1.1 },
  { id: 'type', name: 'Typewriter', css: "700 100px 'Courier Prime'", family: "'Courier Prime'", weight: 700, line: 1.05 }
] as const

export const ARTS = [['hills', 'Hills'], ['grooves', 'Grooves'], ['notes', 'Notes']] as const
export const LOOKS = [['dots', 'Printed dots'], ['inks', 'Two inks'], ['plain', 'As it is']] as const
export const LAYOUTS = [['poster', 'Poster'], ['tape', 'Labels'], ['disc', 'Record'], ['none', 'No words']] as const

export interface CoverDesign {
  source: 'drawn' | 'photo'
  art: (typeof ARTS)[number][0]
  look: (typeof LOOKS)[number][0]
  layout: (typeof LAYOUTS)[number][0]
  palette: string
  font: string
  /** Another drawing from the same song. */
  seed: number
  /** What part of the photo is seen: the middle of it, 0..1, and how far in. */
  x: number
  y: number
  zoom: number
}

export const MAX_ZOOM = 4
const pick = <T extends string>(v: unknown, from: readonly (readonly [T, string])[]): T => (from.some(([id]) => id === v) ? (v as T) : from[0][0])

export function normalizeDesign(raw: unknown): CoverDesign {
  const r = (raw ?? {}) as Record<string, unknown>
  return {
    source: r.source === 'photo' ? 'photo' : 'drawn',
    art: pick(r.art, ARTS), look: pick(r.look, LOOKS), layout: pick(r.layout, LAYOUTS),
    palette: PALETTES.some((p) => p.id === r.palette) ? String(r.palette) : PALETTES[0].id,
    font: FONTS.some((f) => f.id === r.font) ? String(r.font) : FONTS[0].id,
    seed: clamp(Math.round(num(r.seed, 0)), 0, 1e6),
    x: clamp(num(r.x, 0.5), 0, 1), y: clamp(num(r.y, 0.5), 0, 1), zoom: clamp(num(r.zoom, 1), 1, MAX_ZOOM)
  }
}

/** The square of the photo that is seen, in its own pixels; never past its edges. */
export function cropOf(width: number, height: number, d: Pick<CoverDesign, 'x' | 'y' | 'zoom'>) {
  const side = Math.min(width, height) / d.zoom
  return { x: clamp(d.x * width - side / 2, 0, width - side), y: clamp(d.y * height - side / 2, 0, height - side), side }
}

/**
 * The same JPEG without its extras. Stores don't take colour profiles or
 * rotation notes, and a photo's extras can say where it was taken.
 */
export function plainJpeg(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('not a JPEG')
  const out = new Uint8Array(bytes.length)
  out.set([0xff, 0xd8])
  let to = 2
  let at = 2
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const kind = bytes[at + 1]
    // The picture itself: everything from here on is kept.
    if (kind === 0xda) break
    const length = 2 + ((bytes[at + 2] << 8) | bytes[at + 3])
    const extra = (kind >= 0xe1 && kind <= 0xef) || kind === 0xfe
    if (!extra) {
      out.set(bytes.subarray(at, at + length), to)
      to += length
    }
    at += length
  }
  out.set(bytes.subarray(at), to)
  return out.slice(0, to + bytes.length - at)
}
