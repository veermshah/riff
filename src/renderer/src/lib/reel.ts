import { isBassRole, isDrumKit, instrumentDef } from '@shared/instruments'
import { pitchToMidi, STEPS_PER_BAR, type Song, type Track } from '@shared/song'
import { colorFor, INK, paperColorFor } from './colors'

// The loop wound onto a tape reel: the first step is at the top and time runs clockwise.
// Bass notes are petals around the hub, chords are arcs, melodies are flowers, drums sit on the rim.
// All sizes are in reel units; the rim is at HIT.

const TAU = Math.PI * 2
export const HIT = 556
/** Radius that holds everything except the rays. */
export const REEL_R = 640
const HUB = 54
const BASS: [number, number] = [66, 210]
const ARCS: [number, number] = [222, 398]
const LEAD = 452

const MELODIC = new Set(['Mallets', 'Woodwinds', 'Voices', 'Brass'])
const isMelody = (t: Track) => ['lead', 'pluck', 'soft-lead', 'glass-bells'].includes(t.instrument) || MELODIC.has(instrumentDef(t.instrument).category)

export interface ReelLook {
  cx: number
  cy: number
  /** Pixels per reel unit. */
  k: number
  /** Turn of the whole reel, in radians. */
  rot?: number
  /** Playback position in steps, or -1. Notes swell as they sound. */
  pos?: number
  /** Printed on the blue plate instead of on paper. */
  onBlue?: boolean
  /** How far the hi-hat rays reach, in reel units. */
  rayTo?: number
  /** Draw the rays as halftone dots with this spacing in pixels; 0 draws a flat tint. */
  dots?: number
}

export function drawReel(g: CanvasRenderingContext2D, song: Song, look: ReelLook): void {
  const { cx, cy, k, rot = 0, pos = -1, onBlue = false, rayTo = REEL_R, dots = 0 } = look
  const total = song.bars * STEPS_PER_BAR
  const ground = onBlue ? INK.blue : INK.paper
  const inkOf = onBlue ? colorFor : paperColorFor
  const ang = (s: number) => (s / total) * TAU - Math.PI / 2 + rot
  // Drawn for 32 steps; longer loops need smaller marks.
  const fit = Math.min(1.1, 32 / total) ** 0.8
  const pop = (start: number) => {
    if (pos < 0) return 0
    const since = (pos - start + total) % total
    return since < 3 ? (1 - since / 3) ** 2 : 0
  }
  const at = (r: number, s: number, draw: () => void) => {
    const a = ang(s)
    g.save()
    g.translate(cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k)
    g.rotate(a + Math.PI / 2)
    g.scale(k, k)
    draw()
    g.restore()
  }

  const heard = song.tracks.filter((t) => !t.muted && t.notes.length)
  const drums = heard.filter((t) => isDrumKit(t.instrument)).flatMap((t) => t.notes)
  const bass = heard.filter((t) => isBassRole(t.instrument))
  const melodies = heard.filter((t) => !isDrumKit(t.instrument) && !isBassRole(t.instrument) && isMelody(t))
  const chords = heard.filter((t) => !isDrumKit(t.instrument) && !isBassRole(t.instrument) && !isMelody(t))

  // Hats and rides: rays from the rim outwards.
  const rays = drums
    .filter((n) => n.pitch === 'hat' || n.pitch === 'ride')
    .map((n) => ({ a0: ang(n.start + 0.12), a1: ang(n.start + 0.88), v: n.velocity }))
  const r0 = (HIT - 40) * k
  const r1 = rayTo * k
  if (rays.length && dots > 0) halftoneRays(g, rays, cx, cy, r0, r1, dots)
  else {
    for (const ray of rays) {
      g.globalAlpha = 0.3 + 0.35 * ray.v
      g.fillStyle = INK.pink
      g.beginPath()
      g.arc(cx, cy, r0, ray.a0, ray.a1)
      g.arc(cx, cy, r1, ray.a1, ray.a0, true)
      g.closePath()
      g.fill()
    }
    g.globalAlpha = 1
  }

  for (const n of drums) {
    if (n.pitch === 'hat' || n.pitch === 'ride') continue
    const z = (1 + 0.24 * pop(n.start)) * (0.5 + 0.5 * n.velocity) * fit
    at(HIT, n.start + 0.5, () => {
      if (n.pitch === 'snare' || n.pitch === 'clap') {
        g.fillStyle = ground
        burst(g, 104 * z, 0.64, n.start)
        g.fillStyle = INK.pink
        burst(g, 90 * z, 0.57, n.start)
        return
      }
      if (n.pitch === 'openhat' || n.pitch === 'crash') {
        g.fillStyle = ground
        disc(g, 54 * z)
        g.strokeStyle = INK.pink
        g.lineWidth = 19 * z
        g.beginPath()
        g.arc(0, 0, 36 * z, 0, TAU)
        g.stroke()
        return
      }
      const r = (n.pitch === 'kick' ? 72 : 42) * z
      g.fillStyle = ground
      disc(g, r + 12)
      g.fillStyle = INK.pink
      disc(g, r)
    })
  }

  bass.forEach((t) => {
    g.fillStyle = inkOf(t.instrument)
    const range = pitchRange([t])
    for (const n of t.notes) {
      const len = Math.max(n.length, 1.7)
      const outer = (BASS[1] - 60 + 60 * height(n.pitch, range)) * (1 + 0.08 * pop(n.start))
      g.save()
      g.translate(cx, cy)
      g.rotate(ang(n.start + len / 2))
      g.scale(k, k)
      petal(g, BASS[0], outer, Math.min(0.5, (len / (total * 2)) * TAU * 0.93))
      g.restore()
    }
  })

  // Each chord part gets its own band of rings.
  const band = (ARCS[1] - ARCS[0]) / Math.max(1, chords.length)
  chords.forEach((t, i) => {
    // One ring per pitch the part uses, lowest inside, so the voices of a chord stay apart.
    const pitches = [...new Set(t.notes.map((n) => pitchToMidi(n.pitch) ?? 0))].sort((a, b) => a - b)
    const step = Math.min(band / pitches.length, 58)
    const w = step * 0.62
    for (const n of t.notes) {
      const r = ARCS[0] + i * band + (pitches.indexOf(pitchToMidi(n.pitch) ?? 0) + 0.5) * step
      const arc = (width: number) => {
        g.lineWidth = width * k
        g.beginPath()
        g.arc(cx, cy, r * k, ang(n.start + 0.07), ang(n.start + n.length - 0.07))
        g.stroke()
      }
      g.strokeStyle = inkOf(t.instrument)
      arc(w * (1 + 0.16 * pop(n.start)))
    }
  })

  melodies.forEach((t, i) => {
    const range = pitchRange([t])
    for (const n of t.notes) {
      const size = (30 + Math.min(8, n.length) * 5) * (1 + 0.3 * pop(n.start)) * Math.max(0.55, fit)
      at(LEAD - 20 + 40 * height(n.pitch, range) - i * 24, n.start + n.length / 2, () => {
        g.fillStyle = ground
        flower(g, size + 10)
        g.fillStyle = inkOf(t.instrument)
        flower(g, size)
      })
    }
  })

  hub(g, cx, cy, k, rot, onBlue ? INK.paper : INK.blue)
}

/** The toothed ring in the middle of a cassette reel. */
export function hub(g: CanvasRenderingContext2D, cx: number, cy: number, k: number, rot: number, color: string): void {
  const r = HUB * k
  g.strokeStyle = g.fillStyle = color
  g.lineWidth = r * 0.32
  g.beginPath()
  g.arc(cx, cy, r * 0.84, 0, TAU)
  g.stroke()
  for (let i = 0; i < 6; i++) {
    g.save()
    g.translate(cx, cy)
    g.rotate((i / 6) * TAU + rot)
    g.fillRect(r * 0.4, -r * 0.12, r * 0.36, r * 0.24)
    g.restore()
  }
}

function pitchRange(tracks: Track[]): [number, number] {
  const m = tracks.flatMap((t) => t.notes.map((n) => pitchToMidi(n.pitch))).filter((v): v is number => v !== null)
  return m.length ? [Math.min(...m), Math.max(...m)] : [60, 60]
}

/** Where a pitch sits in its part's range, 0 (lowest) to 1. */
function height(pitch: string, [lo, hi]: [number, number]): number {
  const m = pitchToMidi(pitch)
  return m === null || hi === lo ? 0.5 : (m - lo) / (hi - lo)
}

function disc(g: CanvasRenderingContext2D, r: number): void {
  g.beginPath()
  g.arc(0, 0, r, 0, TAU)
  g.fill()
}

function burst(g: CanvasRenderingContext2D, r: number, inner: number, seed: number): void {
  const spikes = 12
  g.beginPath()
  for (let i = 0; i < spikes * 2; i++) {
    // Slightly uneven spikes, the same every time for the same step.
    const wobble = 0.9 + 0.14 * Math.abs(Math.sin((i + 1) * 12.9898 + seed * 78.233))
    const a = (i / (spikes * 2)) * TAU
    const d = i % 2 ? r * inner : r * wobble
    g.lineTo(Math.cos(a) * d, Math.sin(a) * d)
  }
  g.closePath()
  g.fill()
}

function flower(g: CanvasRenderingContext2D, r: number): void {
  for (let i = 0; i < 6; i++) {
    g.save()
    g.rotate((i / 6) * TAU)
    g.beginPath()
    g.moveTo(0, -r * 0.14)
    g.bezierCurveTo(r * 0.46, -r * 0.42, r * 0.36, -r * 0.98, 0, -r)
    g.bezierCurveTo(-r * 0.36, -r * 0.98, -r * 0.46, -r * 0.42, 0, -r * 0.14)
    g.fill()
    g.restore()
  }
}

/** A petal from r0 to r1 along angle 0, `half` radians to each side. */
function petal(g: CanvasRenderingContext2D, r0: number, r1: number, half: number): void {
  const mid = r1 / (1 + Math.sin(half))
  const r = mid * Math.sin(half)
  g.beginPath()
  g.moveTo(r0 * Math.cos(half), -r0 * Math.sin(half))
  g.lineTo(mid * Math.cos(half), -r)
  g.arc(mid * Math.cos(half), 0, r, -Math.PI / 2, Math.PI / 2)
  g.lineTo(r0 * Math.cos(half), r0 * Math.sin(half))
  g.arc(0, 0, r0, half, -half, true)
  g.closePath()
  g.fill()
}

/** Rays as a halftone: one turned grid of dots, each as big as the ink is dense there. */
function halftoneRays(g: CanvasRenderingContext2D, rays: { a0: number; a1: number; v: number }[], cx: number, cy: number, r0: number, r1: number, pitch: number): void {
  const turn = (75 * Math.PI) / 180
  const cos = Math.cos(turn)
  const sin = Math.sin(turn)
  const n = Math.ceil(r1 / pitch)
  g.save()
  g.beginPath()
  for (const ray of rays) {
    g.moveTo(cx + Math.cos(ray.a0) * r0, cy + Math.sin(ray.a0) * r0)
    g.arc(cx, cy, r0, ray.a0, ray.a1)
    g.arc(cx, cy, r1, ray.a1, ray.a0, true)
    g.closePath()
  }
  g.clip()
  g.fillStyle = INK.pink
  g.beginPath()
  for (let u = -n; u <= n; u++) {
    for (let v = -n; v <= n; v++) {
      const x = (u * cos - v * sin) * pitch
      const y = (u * sin + v * cos) * pitch
      const d = Math.hypot(x, y)
      if (d < r0 - pitch || d > r1 + pitch) continue
      const density = 0.74 - 0.62 * ((d - r0) / (r1 - r0))
      const r = pitch * Math.sqrt(Math.max(0.02, density) / Math.PI)
      g.moveTo(cx + x + r, cy + y)
      g.arc(cx + x, cy + y, r, 0, TAU)
    }
  }
  g.fill()
  g.restore()
}
