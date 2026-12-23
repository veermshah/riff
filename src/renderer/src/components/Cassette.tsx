import { useEffect, useRef } from 'react'
import type { Song } from '@shared/song'
import { STEPS_PER_BAR } from '@shared/song'
import { INK } from '../lib/colors'
import { drawReel } from '../lib/reel'

interface Props {
  song: Song
  playing: boolean
  /** Playback position in steps, or -1. */
  position: () => number
  onTitle: (title: string) => void
}

// Drawn in the shell's own units: 1600 x 1000 with 0,0 in the centre.
const W = 1600
const H = 1000
const REEL = { x: 366, y: 128, r: 268 }
const TAU = Math.PI * 2

/** The current song as a cassette: its title on the label, its notes wound on both reels. */
export function Cassette({ song, playing, position, onTitle }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const latest = useRef(song)
  latest.current = song
  const rot = useRef(0)

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const draw = () => {
      const pos = playing ? position() : -1
      const total = latest.current.bars * STEPS_PER_BAR
      // The step that is sounding is always at the top.
      if (pos >= 0 && !still) rot.current = -(pos / total) * TAU
      paint(c, latest.current, rot.current, pos)
    }
    draw()
    const ro = new ResizeObserver(draw)
    ro.observe(c)
    let frame = 0
    if (playing) {
      const loop = () => {
        draw()
        frame = requestAnimationFrame(loop)
      }
      frame = requestAnimationFrame(loop)
    }
    return () => {
      ro.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [song, playing, position])

  const yours = song.tracks.some((t) => t.locked && t.notes.length)

  return (
    <div className="cassette">
      <canvas ref={canvas} aria-hidden="true" />
      <div className="cassette-label">
        <input value={song.title} onChange={(e) => onTitle(e.target.value)} aria-label="Song title" spellCheck={false} />
        {yours && <span className="fingerprint" title="This song has a locked part that Claude can't change" />}
      </div>
    </div>
  )
}

function paint(c: HTMLCanvasElement, song: Song, rot: number, pos: number): void {
  const width = c.clientWidth
  if (!width) return
  const dpr = window.devicePixelRatio || 1
  const px = Math.round(width * dpr)
  const py = Math.round((px * H) / W)
  if (c.width !== px || c.height !== py) {
    c.width = px
    c.height = py
  }
  const g = c.getContext('2d')!
  const s = px / W
  g.setTransform(s, 0, 0, s, px / 2, py / 2)
  g.clearRect(-W / 2, -H / 2, W, H)

  g.fillStyle = INK.blue
  g.beginPath()
  g.roundRect(-W / 2, -H / 2, W, H, 54)
  g.fill()

  // Label, cut out of the blue plate, with its three stripes.
  g.fillStyle = INK.paper
  g.beginPath()
  g.roundRect(-734, -444, 1468, 268, 26)
  g.fill()
  ;[INK.pink, INK.yellow, INK.blue].forEach((ink, i) => {
    g.fillStyle = ink
    g.fillRect(-734, -238 + i * 21, 1468, 14)
  })

  // Moulded lines, screws and guide holes.
  g.strokeStyle = g.fillStyle = INK.paper
  g.lineWidth = 5
  g.beginPath()
  g.roundRect(-776, -476, 1552, 952, 34)
  g.stroke()
  g.beginPath()
  g.moveTo(-430, 476)
  g.lineTo(-386, 420)
  g.lineTo(386, 420)
  g.lineTo(430, 476)
  g.stroke()
  for (const [x, y] of [[-734, 432], [734, 432]]) {
    g.beginPath()
    g.arc(x, y, 14, 0, TAU)
    g.stroke()
  }
  for (const x of [-300, 300]) {
    g.beginPath()
    g.arc(x, 448, 13, 0, TAU)
    g.fill()
  }

  // The little window between the reels.
  g.fillStyle = INK.paper
  g.beginPath()
  g.roundRect(-58, 34, 116, 188, 16)
  g.fill()
  g.fillStyle = INK.blue
  for (let y = 52; y < 214; y += 22) for (let x = -44; x < 50; x += 22) {
    g.beginPath()
    g.arc(x, y, 3 + 4 * Math.abs(x / 44), 0, TAU)
    g.fill()
  }

  for (const side of [-1, 1]) {
    const cx = side * REEL.x
    g.save()
    g.beginPath()
    g.arc(cx, REEL.y, REEL.r, 0, TAU)
    g.clip()
    drawReel(g, song, { cx, cy: REEL.y, k: REEL.r / 660, rot, pos, onBlue: true, rayTo: 660 })
    g.restore()
    g.strokeStyle = INK.paper
    g.lineWidth = 6
    g.beginPath()
    g.arc(cx, REEL.y, REEL.r, 0, TAU)
    g.stroke()
  }
}
