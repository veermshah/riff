import { useEffect, useMemo, useRef, useState } from 'react'
import { DRUM_SOUNDS, midiToPitch, pitchToMidi, STEPS_PER_BAR, type Note, type Track } from '@shared/song'
import { instrumentDef, isDrumKit } from '@shared/instruments'
import { colorFor, INK } from '../lib/colors'

interface Props {
  track: Track
  bars: number
  playStep: number
  compact?: boolean
  onChange?: (notes: Note[]) => void
  onPreview?: (note: Note) => void
}


const LABEL_W = 66
const BLACK = new Set([1, 3, 6, 8, 10])

function rowsFor(track: Track): string[] {
  if (isDrumKit(track.instrument)) return [...DRUM_SOUNDS].reverse()
  const [dLo, dHi] = instrumentDef(track.instrument).home
  const midis = track.notes.map((n) => pitchToMidi(n.pitch)).filter((m): m is number => m !== null)
  let lo = Math.min(dLo, ...midis.map((m) => m - 2))
  let hi = Math.max(dHi, ...midis.map((m) => m + 2))
  lo = Math.max(0, lo)
  hi = Math.min(127, hi)
  const rows: string[] = []
  for (let m = hi; m >= lo; m--) rows.push(midiToPitch(m))
  return rows
}

/** Canonical form so "Db4" and "C#4" land on the same row. */
const canon = (pitch: string, drums: boolean) => {
  if (drums) return pitch
  const m = pitchToMidi(pitch)
  return m === null ? pitch : midiToPitch(m)
}

export function PianoRoll({ track, bars, playStep, compact, onChange, onPreview }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = useState(800)
  const drag = useRef<{ note: Note; originStep: number } | null>(null)
  const [draft, setDraft] = useState<Note[] | null>(null)

  const drums = isDrumKit(track.instrument)
  const rows = useMemo(() => rowsFor(track), [track])
  const rowIndex = useMemo(() => new Map(rows.map((r, i) => [r, i])), [rows])
  const totalSteps = bars * STEPS_PER_BAR
  const rowH = compact ? Math.max(2, Math.min(6, 56 / rows.length)) : drums ? 22 : 15
  const height = compact ? 56 : rows.length * rowH
  const labelW = compact ? 0 : LABEL_W
  const stepW = (width - labelW) / totalSteps
  const notes = draft ?? track.notes
  const color = colorFor(track.instrument)

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.floor(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    c.width = width * dpr
    c.height = height * dpr
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, width, height)

    const paper = (alpha: number) => `rgba(243, 239, 230, ${alpha})`

    // Rows and the keys beside them
    if (!compact) {
      rows.forEach((r, i) => {
        const midi = drums ? null : pitchToMidi(r)
        const isBlack = midi !== null && BLACK.has(midi % 12)
        if (!isBlack && !drums) {
          g.fillStyle = paper(0.07)
          g.fillRect(labelW, i * rowH, width - labelW, rowH)
        }
        g.fillStyle = paper(isBlack ? 0.14 : 0.32)
        g.fillRect(0, i * rowH, labelW - 4, rowH - 1.5)
        if (drums || (r.startsWith('C') && !r.startsWith('C#'))) {
          g.fillStyle = INK.paper
          g.font = `bold ${drums ? 12 : 11}px "Courier Prime", monospace`
          g.textBaseline = 'middle'
          g.fillText(r, 6, i * rowH + rowH / 2 + 1)
        }
      })
    }

    // Grid: dashed lines for beats and bars, like a cutting guide
    for (let s = 0; s <= totalSteps; s++) {
      const bar = s % STEPS_PER_BAR === 0
      if (s % 4 !== 0 || (compact && !bar)) continue
      const x = Math.round(labelW + s * stepW) + 0.5
      g.strokeStyle = paper(bar ? 0.75 : 0.34)
      g.setLineDash([4, 4])
      g.beginPath()
      g.moveTo(x, 0)
      g.lineTo(x, height)
      g.stroke()
    }
    g.setLineDash([])

    // Playhead
    if (playStep >= 0 && playStep < totalSteps) {
      g.fillStyle = paper(0.24)
      g.fillRect(labelW + playStep * stepW, 0, stepW, height)
    }

    // Notes. A sliver of bare paper shows beside each one, as if the plates don't quite line up.
    for (const n of notes) {
      const r = rowIndex.get(canon(n.pitch, drums))
      if (r === undefined) continue
      const x = labelW + n.start * stepW + 1
      const w = Math.max(2, n.length * stepW - 2)
      const active = playStep >= n.start && playStep < n.start + n.length
      const y = r * rowH + (compact ? 0 : 2)
      const h = Math.max(1.5, rowH - (compact ? 0.5 : 4))
      const slip = compact ? 0.8 : 1.5
      const bar = (dx: number, dy: number) => {
        g.beginPath()
        g.roundRect(x + dx, y + dy, w, h, compact ? 0.5 : 2)
        g.fill()
      }
      g.fillStyle = INK.paper
      bar(-slip, -slip)
      if (active) bar(0, 0)
      else {
        g.globalAlpha = 0.5 + 0.5 * n.velocity
        g.fillStyle = color
        bar(0, 0)
        g.globalAlpha = 1
      }
    }
  }, [width, height, rows, rowIndex, rowH, labelW, stepW, totalSteps, notes, playStep, drums, compact, color])

  if (compact) {
    return (
      <div ref={wrap} className="roll compact">
        <canvas ref={canvas} style={{ width, height }} />
      </div>
    )
  }

  const cellAt = (e: React.MouseEvent) => {
    const rect = canvas.current!.getBoundingClientRect()
    const x = e.clientX - rect.left - labelW
    const y = e.clientY - rect.top
    return { step: Math.floor(x / stepW), row: Math.floor(y / rowH) }
  }

  const onMouseDown = (e: React.MouseEvent) => {
    if (!onChange) return
    const { step, row } = cellAt(e)
    if (step < 0 || step >= totalSteps || row < 0 || row >= rows.length) return
    const pitch = rows[row]
    const hit = track.notes.find(
      (n) => canon(n.pitch, drums) === pitch && step >= n.start && step < n.start + n.length
    )
    if (hit || e.button === 2) {
      if (hit) onChange(track.notes.filter((n) => n !== hit))
      return
    }
    const note: Note = { pitch, start: step, length: drums ? 1 : 2, velocity: 0.8 }
    note.length = Math.min(note.length, totalSteps - step)
    drag.current = { note, originStep: step }
    setDraft([...track.notes, note])
    onPreview?.(note)
  }

  const onMouseMove = (e: React.MouseEvent) => {
    const d = drag.current
    if (!d || drums) return
    const { step } = cellAt(e)
    const length = Math.max(1, Math.min(totalSteps - d.originStep, step - d.originStep + 1))
    if (length !== d.note.length) {
      d.note = { ...d.note, length }
      setDraft([...track.notes, d.note])
    }
  }

  const finish = () => {
    const d = drag.current
    if (!d) return
    drag.current = null
    setDraft(null)
    onChange?.([...track.notes, d.note].sort((a, b) => a.start - b.start))
  }

  return (
    <div ref={wrap} className="roll">
      <canvas
        ref={canvas}
        style={{ width, height, cursor: 'crosshair' }}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={finish}
        onMouseLeave={finish}
        onContextMenu={(e) => e.preventDefault()}
      />
    </div>
  )
}
