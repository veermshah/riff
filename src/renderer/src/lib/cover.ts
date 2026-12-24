import { COVER_BYTES, COVER_SIZE, FONTS, PALETTES, cropOf, plainJpeg, type CoverDesign, type Palette } from '@shared/cover'
import { pitchToMidi, type Song } from '@shared/song'
import { random } from '@shared/codecs/pcm'

// Prints a cover the way a two-colour press would: a dark and a light plate,
// laid over each other a little askew, with specks where the ink didn't take.
// Everything is measured in parts of the cover's side, so the small preview
// and the finished file are the same picture.

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export interface CoverInput {
  design: CoverDesign
  song: Song
  title: string
  artist: string
  photo: ImageBitmap | null
}

const TAU = Math.PI * 2

// ---------------------------------------------------------------------------
// The song as something to draw
// ---------------------------------------------------------------------------

interface Mark {
  /** 0..1 through the song */
  at: number
  length: number
  /** 0 (lowest) to 1 (highest) within its own instrument */
  height: number
  velocity: number
}
interface Voice {
  drums: boolean
  marks: Mark[]
}

function voicesOf(song: Song, rnd: () => number): Voice[] {
  const steps = Math.max(16, song.bars * 16)
  const voices = song.tracks.flatMap((t): Voice[] => {
    if (!t.notes.length) return []
    const drums = t.instrument === 'drums'
    const names = [...new Set(t.notes.map((n) => n.pitch))]
    const pitch = (p: string) => (drums ? names.indexOf(p) : pitchToMidi(p) ?? 60)
    const all = t.notes.map((n) => pitch(n.pitch))
    const [lo, hi] = [Math.min(...all), Math.max(...all)]
    return [{ drums, marks: t.notes.map((n, i) => ({ at: n.start / steps, length: n.length / steps, height: hi > lo ? (all[i] - lo) / (hi - lo) : 0.5, velocity: n.velocity })) }]
  })
  if (voices.length) return voices
  // Nothing but singing, or nothing yet: a tune made up from the title.
  return [0, 1, 2].map((k) => ({ drums: k === 2, marks: Array.from({ length: 24 }, (_, i) => ({ at: i / 24, length: 1 / 30, height: rnd(), velocity: 0.8 })) }))
}

/** The same song and number always give the same picture. */
function seedOf(song: Song, extra: number): number {
  let h = 2166136261 ^ extra
  const add = (s: string) => { for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) }
  add(song.title)
  for (const t of song.tracks) for (const n of t.notes) add(`${n.pitch}${n.start}`)
  return h >>> 0
}

// ---------------------------------------------------------------------------
// Halftone: tone as dots of different sizes, on a turned grid
// ---------------------------------------------------------------------------

function dots(g: Ctx, s: number, cells: number, angle: number, tone: (x: number, y: number) => number) {
  const cell = 1 / cells
  const [c, sn] = [Math.cos(angle), Math.sin(angle)]
  const reach = Math.ceil(cells * 0.75)
  g.beginPath()
  for (let i = -reach; i <= reach; i++) {
    for (let j = -reach; j <= reach; j++) {
      const x = 0.5 + (i * c - j * sn) * cell
      const y = 0.5 + (i * sn + j * c) * cell
      if (x < -cell || y < -cell || x > 1 + cell || y > 1 + cell) continue
      const t = tone(Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y)))
      if (t <= 0.02) continue
      // Past three quarters the dots meet and close up.
      const r = Math.sqrt(Math.min(1, t)) * cell * 0.74 * s
      g.moveTo(x * s + r, y * s)
      g.arc(x * s, y * s, r, 0, TAU)
    }
  }
  g.fill()
}

// ---------------------------------------------------------------------------
// Drawn art. Each fills a dark and a light plate.
// ---------------------------------------------------------------------------

interface Plates {
  dark: Ctx
  light: Ctx
  s: number
}
type Art = (p: Plates, voices: Voice[], rnd: () => number) => void

/** A curve through the tune of a voice, from one side of the cover to the other. */
function ridge(v: Voice, points: number, shift: number): number[] {
  const out = Array.from({ length: points }, (_, i) => {
    const at = (i / (points - 1) + shift) % 1
    let sum = 0
    let weight = 0
    for (const m of v.marks) {
      const d = Math.min(Math.abs(m.at - at), 1 - Math.abs(m.at - at))
      const w = Math.exp(-((d * points * 0.55) ** 2)) * m.velocity
      sum += m.height * w
      weight += w
    }
    return weight > 1e-4 ? sum / weight : 0.35
  })
  return out
}

function hill(g: Ctx, s: number, heights: number[], top: number, tall: number) {
  const at = (i: number): [number, number] => [((i / (heights.length - 1)) * 1.1 - 0.05) * s, (top - heights[i] * tall) * s]
  g.beginPath()
  g.moveTo(-0.1 * s, 1.1 * s)
  g.lineTo(...at(0))
  for (let i = 1; i < heights.length; i++) {
    const [x0, y0] = at(i - 1)
    const [x1, y1] = at(i)
    g.bezierCurveTo((x0 + x1) / 2, y0, (x0 + x1) / 2, y1, x1, y1)
  }
  g.lineTo(1.1 * s, 1.1 * s)
  g.closePath()
}

const ART: Record<CoverDesign['art'], Art> = {
  /** A landscape: every instrument's tune is a ridge, under a big sun. */
  hills({ dark, light, s }, voices, rnd) {
    const [sx, sy, sr] = [0.3 + rnd() * 0.4, 0.4 + rnd() * 0.08, 0.2 + rnd() * 0.07]
    dots(light, s, 78, 0.26, (_, y) => Math.max(0, 0.62 - y * 0.95))
    light.beginPath()
    light.arc(sx * s, sy * s, sr * s, 0, TAU)
    light.fill()
    const tunes = [...voices.filter((v) => !v.drums), ...voices.filter((v) => v.drums)]
    const count = 5
    for (let k = 0; k < count; k++) {
      const heights = ridge(tunes[k % tunes.length], 7 + ((k * 2) % 5), rnd())
      const g = k % 2 ? light : dark
      const top = 0.6 + k * 0.105
      if (k % 2) {
        // Bare the paper first, or everything below would print as one dark mass.
        hill(dark, s, heights, top, 0.2 - k * 0.018)
        dark.globalCompositeOperation = 'destination-out'
        dark.fill()
        dark.globalCompositeOperation = 'source-over'
      }
      hill(g, s, heights, top, 0.2 - k * 0.018)
      if (k === 0) {
        g.save()
        g.clip()
        dots(g, s, 92, 0.78, (_, y) => 0.25 + (y - 0.4) * 0.9)
        g.restore()
      } else g.fill()
    }
  },
  /** The song as a record: one turn is the whole song, each instrument has its own grooves. */
  grooves({ dark, light, s }, voices, rnd) {
    const [cx, cy] = [(0.35 + rnd() * 0.45) * s, (0.4 + rnd() * 0.25) * s]
    const turn = rnd() * TAU
    dots(light, s, 70, 0.4, (x, y) => 0.42 - Math.hypot(x - cx / s, y - cy / s) * 0.35)
    const inner = 0.13
    const outer = 1.02
    const band = (outer - inner) / Math.max(3, voices.length)
    for (let k = 0; k < Math.max(3, voices.length); k++) {
      const v = voices[k % voices.length]
      const g = k % 2 ? light : dark
      const rows = 7
      const wide = (band / rows) * 0.62
      g.lineWidth = wide * s
      g.lineCap = 'round'
      for (const m of v.marks) {
        const r = (inner + k * band + Math.round(m.height * (rows - 1)) * (band / rows) + band / rows / 2) * s
        const from = turn + m.at * TAU
        g.beginPath()
        g.arc(cx, cy, r, from, from + Math.max(m.length * TAU * 0.86, 0.02))
        g.stroke()
      }
    }
    dark.beginPath()
    dark.arc(cx, cy, inner * 0.78 * s, 0, TAU)
    dark.arc(cx, cy, inner * 0.2 * s, 0, TAU, true)
    dark.fill()
  },
  /** The notes themselves, as large printed shapes. */
  notes({ dark, light, s }, voices, rnd) {
    dots(light, s, 64, 0.26, (x, y) => 0.08 + 0.4 * (1 - y) * (0.6 + 0.4 * x))
    // A short stretch of the song fills the cover; all of it would be confetti.
    const ends = Math.max(...voices.flatMap((v) => v.marks.map((m) => m.at + m.length)), 0.05)
    const span = Math.min(ends, 1)
    const wide = Math.min(1, Math.max(span / 6, Math.min(span, 0.125)))
    const from = Math.floor(rnd() * Math.max(1, span / wide)) * wide
    const lanes = voices.slice(0, 6)
    lanes.forEach((v, k) => {
      const g = k % 2 ? light : dark
      const seen = v.marks.filter((m) => m.at + m.length > from && m.at < from + wide)
      for (const m of seen.length ? seen : v.marks) {
        const x = (((m.at - from) / wide) % 1) * 1.08 - 0.04
        const y = 0.94 - ((k + m.height * 1.4) / (lanes.length + 0.6)) * 0.9
        if (v.drums) {
          g.beginPath()
          g.arc(x * s, y * s, (0.02 + m.velocity * 0.035) * s, 0, TAU)
          g.fill()
        } else {
          const h = 0.052
          g.beginPath()
          g.roundRect(x * s, (y - h / 2) * s, Math.max((m.length / wide) * 1.02, 0.05) * s, h * s, h * 0.5 * s)
          g.fill()
        }
      }
    })
  }
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

/** Brightness of the visible part of the photo, on a small grid, stretched so there is a real dark and light. */
function brightness(photo: ImageBitmap, d: CoverDesign, n: number) {
  const c = new OffscreenCanvas(n, n)
  const g = c.getContext('2d', { willReadFrequently: true })!
  const crop = cropOf(photo.width, photo.height, d)
  g.imageSmoothingQuality = 'high'
  g.drawImage(photo, crop.x, crop.y, crop.side, crop.side, 0, 0, n, n)
  const { data } = g.getImageData(0, 0, n, n)
  const v = new Float32Array(n * n)
  for (let i = 0; i < v.length; i++) v[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255
  const sorted = Float32Array.from(v).sort()
  const [lo, hi] = [sorted[Math.floor(v.length * 0.02)], sorted[Math.floor(v.length * 0.98)]]
  const scale = 1 / Math.max(0.05, hi - lo)
  const stretch = (b: number) => Math.min(1, Math.max(0, (b - lo) * scale))
  return { stretch, at: (x: number, y: number) => stretch(v[Math.min(n - 1, Math.floor(y * n)) * n + Math.min(n - 1, Math.floor(x * n))]) }
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

/** Every shade of grey becomes ink: dark, then light, then bare paper. */
function twoInks(s: number, photo: ImageBitmap, d: CoverDesign, p: Palette): OffscreenCanvas {
  const g = new OffscreenCanvas(s, s).getContext('2d', { willReadFrequently: true })!
  const crop = cropOf(photo.width, photo.height, d)
  g.imageSmoothingQuality = 'high'
  g.drawImage(photo, crop.x, crop.y, crop.side, crop.side, 0, 0, s, s)
  const stretch = brightness(photo, d, 200).stretch
  const stops = [rgb(p.dark), rgb(p.light), rgb(p.paper)]
  const table = Array.from({ length: 256 }, (_, i) => {
    const t = stretch(i / 255) * 2
    const k = Math.min(1, Math.floor(t))
    return stops[k].map((v, c) => v + (stops[k + 1][c] - v) * (t - k))
  })
  // In strips, so a large cover never needs a second copy of itself in memory.
  for (let y = 0; y < s; y += 500) {
    const img = g.getImageData(0, y, s, Math.min(500, s - y))
    const px = img.data
    for (let i = 0; i < px.length; i += 4) {
      const [red, green, blue] = table[Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2])]
      px[i] = red
      px[i + 1] = green
      px[i + 2] = blue
    }
    g.putImageData(img, 0, y)
  }
  return g.canvas
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

const plate = (s: number, ink: string) => {
  const g = new OffscreenCanvas(s, s).getContext('2d')!
  g.fillStyle = g.strokeStyle = ink
  return g
}

/** Small specks where the ink missed the paper. */
function wear(g: Ctx, s: number, rnd: () => number, amount: number) {
  g.save()
  g.globalCompositeOperation = 'destination-out'
  g.beginPath()
  for (let i = 0; i < amount; i++) {
    const [x, y, r] = [rnd() * s, rnd() * s, (0.0003 + rnd() ** 6 * 0.0022) * s]
    g.moveTo(x + r, y)
    g.arc(x, y, r, 0, TAU)
  }
  g.fill()
  g.restore()
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

interface Fitted {
  lines: string[]
  size: number
}

/** The largest size at which the words fit a box, broken between words. Never cut off. */
function fit(g: Ctx, text: string, font: (size: number) => string, line: number, width: number, height: number, most: number, maxLines = 4): Fitted {
  const words = text.trim().split(/\s+/)
  const wrap = (size: number) => {
    g.font = font(size)
    const lines: string[] = []
    for (const w of words) {
      const joined = lines.length ? `${lines.at(-1)} ${w}` : w
      if (lines.length && g.measureText(joined).width <= width) lines[lines.length - 1] = joined
      else lines.push(w)
    }
    return lines
  }
  const fits = (size: number) => {
    const lines = wrap(size)
    return lines.length <= maxLines && lines.length * size * line <= height && lines.every((l) => g.measureText(l).width <= width)
  }
  let [lo, hi] = [1, most]
  if (fits(most)) lo = most
  else for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2
    if (fits(mid)) lo = mid
    else hi = mid
  }
  return { lines: wrap(lo), size: lo }
}

const small = (size: number) => `700 ${size}px 'Courier Prime', monospace`
const edgeOf = (s: number) => 0.075 * s

function faceOf(d: CoverDesign) {
  const font = FONTS.find((f) => f.id === d.font) ?? FONTS[0]
  return { line: font.line, big: (size: number) => `${font.weight} ${size}px ${font.family}, sans-serif` }
}

/** The block of ink at the top of a poster: its words, and how high it is. */
function posterOf(g: Ctx, s: number, { design, title, artist }: CoverInput) {
  const { line, big } = faceOf(design)
  const edge = edgeOf(s)
  const t = title ? fit(g, title, big, line, s - edge * 2, 0.34 * s, 0.27 * s, 3) : null
  const a = artist ? fit(g, artist, small, 1.1, s - edge * 2, 0.07 * s, 0.056 * s, 1) : null
  const high = (t ? t.lines.length * t.size * line : 0) + (a ? a.size * 1.1 : 0) + (t && a ? 0.03 * s : 0) + edge * 1.7
  return { t, a, high: t || a ? high : 0 }
}

function words(g: Ctx, s: number, input: CoverInput, p: Palette) {
  const { design, title, artist } = input
  const { line: lead, big } = faceOf(design)
  const edge = edgeOf(s)
  const draw = (f: Fitted, line: number, x: number, y: number) => f.lines.forEach((l, i) => g.fillText(l, x, y + (i + 0.5) * f.size * line))
  g.textBaseline = 'middle'
  g.textAlign = 'left'

  if (design.layout === 'poster') {
    // A solid block of the dark ink, with the words left bare.
    const { t, a, high } = posterOf(g, s, input)
    g.fillStyle = p.dark
    g.fillRect(0, 0, s, high)
    g.fillStyle = p.paper
    let y = edge * 0.85
    if (t) {
      g.font = big(t.size)
      draw(t, lead, edge, y)
      y += t.lines.length * t.size * lead + 0.03 * s
    }
    if (a) {
      g.font = small(a.size)
      draw(a, 1.1, edge, y)
    }
  } else if (design.layout === 'tape') {
    // One strip of paper per line, like labels on a cassette.
    const strip = (f: Fitted, face: (n: number) => string, line: number, bottom: number, ink: string, ground: string) => {
      const step = f.size * line * 1.18
      let y = bottom - f.lines.length * step
      g.font = face(f.size)
      for (const l of f.lines) {
        const wide = g.measureText(l).width + f.size * 0.56
        g.fillStyle = ground
        g.fillRect(edge, y, wide, step + 1)
        g.fillStyle = ink
        g.fillText(l, edge + f.size * 0.28, y + step / 2)
        y += step
      }
      return bottom - f.lines.length * step
    }
    let bottom = s - edge
    if (artist) bottom = strip(fit(g, artist, small, 1.1, s * 0.72, 0.075 * s, 0.05 * s, 1), small, 1.1, bottom, p.paper, p.dark)
    if (title) strip(fit(g, title, big, lead, s * 0.72, 0.42 * s, 0.17 * s, 4), big, lead, bottom, p.dark, p.paper)
  } else if (design.layout === 'disc') {
    const r = 0.33 * s
    const mid = s / 2
    g.fillStyle = p.dark
    g.beginPath()
    g.arc(mid, mid, r, 0, TAU)
    g.fill()
    g.strokeStyle = p.paper
    g.lineWidth = 0.004 * s
    g.beginPath()
    g.arc(mid, mid, r * 0.93, 0, TAU)
    g.stroke()
    g.fillStyle = p.paper
    g.textAlign = 'center'
    const t = title && fit(g, title, big, lead, r * 1.42, r * 0.86, 0.17 * s, 4)
    const a = artist && fit(g, artist, small, 1.1, r * 1.2, r * 0.2, 0.042 * s, 1)
    const high = (t ? t.lines.length * t.size * lead : 0) + (a ? a.size * 1.1 + (t ? 0.025 * s : 0) : 0)
    let y = mid - high / 2
    if (t) {
      g.font = big(t.size)
      draw(t, lead, mid, y)
      y += t.lines.length * t.size * lead + 0.025 * s
    }
    if (a) {
      g.font = small(a.size)
      draw(a, 1.1, mid, y)
    }
  }
}

/** Draw the whole cover, `s` pixels wide. */
export function drawCover(g: Ctx, s: number, input: CoverInput) {
  const { design, song, photo } = input
  const p = PALETTES.find((x) => x.id === design.palette) ?? PALETTES[0]
  const rnd = random(seedOf(song, design.seed))
  g.save()
  g.globalCompositeOperation = 'source-over'
  g.fillStyle = p.paper
  g.fillRect(0, 0, s, s)

  // Under a poster's block of words, the middle of the picture moves down to stay the middle.
  const down = design.layout === 'poster' ? posterOf(g, s, input).high / 2 : 0
  if (design.source === 'photo' && photo && design.look === 'inks') g.drawImage(twoInks(s, photo, design, p), 0, down)
  else if (design.source === 'photo' && photo && design.look === 'plain') {
    const crop = cropOf(photo.width, photo.height, design)
    g.imageSmoothingQuality = 'high'
    g.drawImage(photo, crop.x, crop.y, crop.side, crop.side, 0, down, s, s)
  } else {
    const [dark, light] = [plate(s, p.dark), plate(s, p.light)]
    if (design.source === 'photo' && photo) {
      const cells = 150
      const { at } = brightness(photo, design, cells * 2)
      // The light ink steps back in the deepest shadows, where both together turn to mud.
      dots(light, s, cells, 0.26, (x, y) => {
        const shade = 1 - at(x, y)
        return Math.min(0.95, shade * 1.5) - Math.max(0, shade - 0.6) * 1.9
      })
      dots(dark, s, cells, 0.98, (x, y) => ((1 - at(x, y)) ** 1.8) * 1.1)
    } else ART[design.art]({ dark, light, s }, voicesOf(song, rnd), rnd)
    wear(dark, s, rnd, 5000)
    wear(light, s, rnd, 5000)
    g.globalCompositeOperation = 'multiply'
    // The second plate never lands exactly on the first. It is a touch larger, so no edge stays bare.
    g.drawImage(light.canvas, -0.0025 * s, down - 0.0065 * s, 1.009 * s, 1.009 * s)
    g.drawImage(dark.canvas, 0, down)
    g.globalCompositeOperation = 'source-over'
  }
  words(g, s, input, p)
  g.restore()
}

/** Fonts load when they are first needed; a canvas doesn't wait for them by itself. */
export const loadFonts = (text: string) => Promise.all([...FONTS.map((f) => f.css), "700 100px 'Courier Prime'"].map((css) => document.fonts.load(css, text || 'A').catch(() => [])))

/** The finished file: 3000 x 3000, sRGB, no extras, small enough for every store. */
export async function printCover(input: CoverInput): Promise<Blob> {
  await loadFonts(input.title + input.artist)
  const canvas = new OffscreenCanvas(COVER_SIZE, COVER_SIZE)
  const g = canvas.getContext('2d', { alpha: false })
  if (!g) throw new Error('This computer is out of graphics memory. Close other apps and try again.')
  drawCover(g, COVER_SIZE, input)
  for (const quality of [0.94, 0.88, 0.8, 0.7, 0.55]) {
    const jpeg = plainJpeg(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality })).arrayBuffer()))
    if (jpeg.length <= COVER_BYTES) return new Blob([jpeg], { type: 'image/jpeg' })
  }
  throw new Error('This cover has too much detail to fit in the 10 MB that stores allow. Choose another look.')
}

/** Read a picture the person chose. */
export async function openPhoto(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('Riff can’t open this kind of picture. Save it as a JPG or PNG first, then try again.')
  }
}
