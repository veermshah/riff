import { useEffect, useRef } from 'react'
import { demoSong } from '../lib/demo'
import { drawReel } from '../lib/reel'

const SIZE = 1500

/** Riff's demo song wound onto one big reel, for the start screen. Printed once, then only turned. */
export function DemoReel({ busy }: { busy: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    c.width = c.height = SIZE * dpr
    const g = c.getContext('2d')!
    g.scale(dpr, dpr)
    drawReel(g, demoSong(), { cx: SIZE / 2, cy: SIZE / 2, k: 0.56, rayTo: SIZE / 2 / 0.56, dots: 9 })
  }, [])

  return (
    <div className={`demo-reel${busy ? ' busy' : ''}`} aria-hidden="true">
      <canvas ref={canvas} />
    </div>
  )
}
