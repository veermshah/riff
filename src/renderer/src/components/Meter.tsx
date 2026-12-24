import { useEffect, useRef, type RefObject } from 'react'
import { toDb } from '@shared/dsp/level'

const FLOOR = -54
const place = (v: number) => Math.max(0, Math.min(1, 1 - toDb(v) / FLOOR))

/** Input level with peak hold and a clip lamp. Reads the loudest sample since it last looked. */
export function Meter({ level, wide }: { level: RefObject<number>; wide?: boolean }) {
  const bar = useRef<HTMLDivElement>(null)
  const hold = useRef<HTMLDivElement>(null)
  const clip = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    let id = 0
    let shown = 0
    let peak = 0
    let peakAt = 0
    let clippedAt = -Infinity
    const tick = (now: number) => {
      const v = level.current
      level.current = 0
      shown = Math.max(v, shown * 0.9)
      if (v >= peak || now - peakAt > 1500) {
        peak = Math.max(v, now - peakAt > 1500 ? shown : 0)
        peakAt = now
      }
      if (v >= 0.99) clippedAt = now
      if (bar.current) bar.current.style.transform = `scaleX(${place(shown)})`
      if (hold.current) hold.current.style.left = `${place(peak) * 100}%`
      clip.current?.classList.toggle('on', now - clippedAt < 3000)
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [level])

  return (
    <div className={`meter${wide ? ' wide' : ''}`} title="Microphone level. Your loudest notes should land in the marked part.">
      <div className="meter-track">
        <div className="meter-good" />
        <div className="meter-bar" ref={bar} />
        <div className="meter-hold" ref={hold} />
      </div>
      <span className="clip-lamp" ref={clip}>Too loud</span>
    </div>
  )
}
