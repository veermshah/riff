import { useEffect, useRef, useState } from 'react'
import { STEPS_PER_BAR } from '@shared/song'
import type { Player } from '../hooks/usePlayer'
import type { Range } from '../lib/sequencer'
import { PEAKS_PER_SECOND } from '../lib/audio'

/** A canvas as wide as the song that redraws when its picture changes. */
export function TimelineCanvas({ width, height, draw, ...rest }: { width: number; height: number; draw: (g: CanvasRenderingContext2D, w: number, h: number) => void } & Omit<React.CanvasHTMLAttributes<HTMLCanvasElement>, 'width' | 'height'>) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c || width < 1) return
    // Browsers stop drawing on canvases much wider than this.
    const dpr = Math.min(window.devicePixelRatio || 1, 16000 / width)
    c.width = Math.round(width * dpr)
    c.height = Math.round(height * dpr)
    const g = c.getContext('2d')!
    g.scale(dpr, dpr)
    draw(g, width, height)
  }, [width, height, draw])
  return <canvas ref={ref} style={{ width, height }} {...rest} />
}

/** Draw part of a waveform between two places. */
export function drawWave(g: CanvasRenderingContext2D, peaks: Float32Array, offset: number, seconds: number, x: number, w: number, h: number, scale: number) {
  const per = (seconds * PEAKS_PER_SECOND) / w
  const from = offset * PEAKS_PER_SECOND
  const mid = h / 2
  for (let i = 0; i < w; i++) {
    let m = 0
    for (let j = Math.floor(from + i * per); j <= Math.floor(from + (i + 1) * per) && j < peaks.length; j++) if (peaks[j] > m) m = peaks[j]
    const a = Math.max(0.5, Math.min(1, m * scale) * (mid - 2))
    g.fillRect(x + i, mid - a, 1, a * 2)
  }
}

/** Step under the mouse. */
export const stepAt = (e: { clientX: number; currentTarget: EventTarget }, barW: number) =>
  ((e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left) / barW) * STEPS_PER_BAR

/** Drag across an element to pick a stretch of the song. */
export function useSweep(barW: number, snap: number, total: number, onDone: (r: Range) => void, onClick?: (step: number) => void) {
  const [sweep, setSweep] = useState<Range | null>(null)
  const from = useRef<number | null>(null)
  const span = (a: number, b: number): Range => {
    const lo = Math.max(0, Math.floor(Math.min(a, b) / snap) * snap)
    return [lo, Math.min(total, Math.max(lo + snap, Math.ceil(Math.max(a, b) / snap) * snap))]
  }
  return {
    sweep,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        from.current = stepAt(e, barW)
      },
      onPointerMove: (e: React.PointerEvent) => {
        if (from.current === null) return
        const at = stepAt(e, barW)
        if (sweep || Math.abs(at - from.current) * (barW / STEPS_PER_BAR) > 4) setSweep(span(from.current, at))
      },
      onPointerUp: () => {
        if (from.current === null) return
        if (sweep) onDone(sweep)
        else onClick?.(from.current)
        from.current = null
        setSweep(null)
      },
      onPointerCancel: () => { from.current = null; setSweep(null) }
    }
  }
}

/** Snap to beats when there is room to aim, otherwise to bars. */
export const snapFor = (barW: number) => (barW >= 28 ? 4 : STEPS_PER_BAR)

/** Bar numbers. Click to go there, drag to pick a stretch. */
export function Ruler({ player, barW }: { player: Player; barW: number }) {
  const bars = Math.round(player.total / STEPS_PER_BAR)
  const every = [1, 2, 4, 8, 16].find((n) => n * barW >= 34) ?? 32
  const { sweep, handlers } = useSweep(barW, snapFor(barW), player.total, player.setRegion, (step) => {
    player.setRegion(null)
    player.jump(step)
  })
  const shown = sweep ?? player.region
  return (
    <div className="ruler" title="Click to start from here. Drag to pick a stretch to loop or record." {...(player.locked ? {} : handlers)}>
      {Array.from({ length: Math.ceil(bars / every) }, (_, i) => <span key={i} style={{ left: i * every * barW }}>{i * every + 1}</span>)}
      {shown && <div className="region" style={{ left: (shown[0] / STEPS_PER_BAR) * barW, width: ((shown[1] - shown[0]) / STEPS_PER_BAR) * barW }} />}
    </div>
  )
}
