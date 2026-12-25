import { useEffect, useMemo, useRef, useState } from 'react'
import { clamp, DRUM_SOUNDS, midiToPitch, pitchToMidi, STEPS_PER_BAR, type Note, type Track } from '@shared/song'
import { instrumentDef, isBassRole, isDrumKit } from '@shared/instruments'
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
/** The strip under the notes that shows how loud each one is. */
const LOUD_H = 46
/** How often shift-click strikes a note, in turn. */
const ROLLS = [1, 2, 3, 4, 6, 8]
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

/** What the pointer is doing: drawing a new note, moving or stretching one, or setting how loud one is. */
type Drag =
  | { does: 'draw' | 'stretch'; note: Note; from: Note | null; step: number }
  | { does: 'move'; note: Note; from: Note; step: number; row: number; roll: boolean }
  | { does: 'loud'; start: number }

export function PianoRoll({ track, bars, playStep, compact, onChange, onPreview }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [width, setWidth] = useState(800)
  const drag = useRef<Drag | null>(null)
  const [draft, setDraft] = useState<Note[] | null>(null)
  const [cursor, setCursor] = useState('crosshair')

  const drums = isDrumKit(track.instrument)
  const rows = useMemo(() => rowsFor(track), [track])
  const rowIndex = useMemo(() => new Map(rows.map((r, i) => [r, i])), [rows])
  const totalSteps = bars * STEPS_PER_BAR
  const rowH = compact ? Math.max(2, Math.min(6, 56 / rows.length)) : drums ? 22 : 15
  const rollH = compact ? 56 : rows.length * rowH
  const height = compact ? rollH : rollH + LOUD_H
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
      g.lineTo(x, rollH)
      g.stroke()
    }
    g.setLineDash([])

    // Playhead
    if (playStep >= 0 && playStep < totalSteps) {
      g.fillStyle = paper(0.24)
      g.fillRect(labelW + playStep * stepW, 0, stepW, rollH)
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
      // A roll shows where it is struck.
      if (n.roll && !compact) {
        g.fillStyle = INK.paper
        for (let i = 1; i < n.roll; i++) g.fillRect(x + (w * i) / n.roll - 1, y, 2, h)
      }
    }

    if (!compact) {
      g.fillStyle = paper(0.75)
      g.fillRect(labelW, rollH + 0.5, width - labelW, 1.5)
      g.fillStyle = INK.paper
      g.font = 'bold 12px "Courier Prime", monospace'
      g.textBaseline = 'middle'
      g.fillText('loud', 6, rollH + LOUD_H / 2 + 2)
      for (const n of [...notes].sort((a, b) => b.velocity - a.velocity)) {
        const x = labelW + n.start * stepW + 1
        const h = Math.max(2, n.velocity * (LOUD_H - 8))
        g.fillStyle = color
        g.fillRect(x, height - h, Math.max(3, Math.min(10, stepW - 3)), h)
        g.fillStyle = INK.paper
        g.fillRect(x, height - h, Math.max(3, Math.min(10, stepW - 3)), 2)
      }
    }
  }, [width, height, rollH, rows, rowIndex, rowH, labelW, stepW, totalSteps, notes, playStep, drums, compact, color])

  if (compact) {
    return (
      <div ref={wrap} className="roll compact">
        <canvas ref={canvas} style={{ width, height }} />
      </div>
    )
  }

  const at = (e: React.PointerEvent) => {
    const rect = canvas.current!.getBoundingClientRect()
    const x = e.clientX - rect.left - labelW
    const y = e.clientY - rect.top
    const step = Math.floor(x / stepW)
    const row = Math.floor(y / rowH)
    const inside = step >= 0 && step < totalSteps && row >= 0 && row < rows.length && y < rollH
    // The one on top was drawn last.
    const hit = inside ? track.notes.filter((n) => canon(n.pitch, drums) === rows[row] && step >= n.start && step < n.start + n.length).at(-1) : undefined
    const end = !!hit && !drums && (hit.start + hit.length) * stepW - x < Math.min(8, (hit.length * stepW) / 3)
    return { x, y, step, row, inside, hit, end }
  }

  // Two of the same can't sound at once, and a bass plays one note at a time.
  const bass = isBassRole(track.instrument)
  const change = (was: Note | null, now: Note) =>
    [...track.notes.filter((n) => n !== was && !(n.start === now.start && (bass || canon(n.pitch, drums) === canon(now.pitch, drums)))), now].sort((a, b) => a.start - b.start)

  /** Everything struck at the step nearest the pointer, as loud as the pointer is high. */
  const loudness = (start: number, y: number) => {
    const velocity = Math.round(clamp((height - y) / (LOUD_H - 8), 0.05, 1) * 100) / 100
    return track.notes.map((n) => (n.start === start ? { ...n, velocity } : n))
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (!onChange) return
    const { step, row, inside, hit, end, x, y } = at(e)
    if (y > rollH + 2 && track.notes.length && x > -4) {
      const start = track.notes.reduce((best, n) => (Math.abs((n.start + 0.4) * stepW - x) < Math.abs((best + 0.4) * stepW - x) ? n.start : best), track.notes[0].start)
      drag.current = { does: 'loud', start }
      setDraft(loudness(start, y))
    } else if (!inside) return
    else if (e.button === 2) {
      if (hit) onChange(track.notes.filter((n) => n !== hit))
      return
    } else if (hit) {
      drag.current = end && !e.shiftKey ? { does: 'stretch', note: hit, from: hit, step: hit.start } : { does: 'move', note: hit, from: hit, step, row, roll: e.shiftKey }
    } else {
      const note: Note = { pitch: rows[row], start: step, length: Math.min(drums ? 1 : 2, totalSteps - step), velocity: 0.8 }
      drag.current = { does: 'draw', note, from: null, step }
      setDraft(change(null, note))
      onPreview?.(note)
    }
    canvas.current!.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    const { step, row, hit, end, y } = at(e)
    if (!d) {
      const next = y > rollH + 2 ? 'ns-resize' : end ? 'ew-resize' : hit ? 'grab' : 'crosshair'
      if (next !== cursor) setCursor(next)
      return
    }
    if (d.does === 'loud') return setDraft(loudness(d.start, y))
    if (d.does === 'move') {
      const start = clamp(d.from.start + step - d.step, 0, totalSteps - d.from.length)
      const place = clamp((rowIndex.get(canon(d.from.pitch, drums)) ?? row) + row - d.row, 0, rows.length - 1)
      const note = { ...d.from, start, pitch: place === rowIndex.get(canon(d.from.pitch, drums)) ? d.from.pitch : rows[place] }
      if (note.start === d.note.start && note.pitch === d.note.pitch) return
      if (note.pitch !== d.note.pitch) onPreview?.(note)
      d.note = note
    } else {
      if (drums) return
      const length = clamp(step - d.step + 1, 1, totalSteps - d.step)
      if (length === d.note.length) return
      d.note = { ...d.note, length }
    }
    setDraft(change(d.from, d.note))
  }

  const finish = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    setDraft(null)
    if (e.type === 'pointercancel') return
    if (d.does === 'loud') return onChange?.(loudness(d.start, at(e).y))
    if (d.does === 'move' && d.note === d.from) {
      // It never went anywhere, so it was a click.
      if (!d.roll) return onChange?.(track.notes.filter((n) => n !== d.from))
      const { roll = 1, ...note } = d.from
      const next = ROLLS[(ROLLS.indexOf(roll) + 1) % ROLLS.length]
      const struck = { ...note, ...(next > 1 ? { roll: next } : {}) }
      onPreview?.(struck)
      return onChange?.(change(d.from, struck))
    }
    if (d.note !== d.from) onChange?.(change(d.from, d.note))
  }

  return (
    <div ref={wrap} className="roll">
      <canvas
        ref={canvas}
        style={{ width, height, cursor, touchAction: 'pan-y' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        onContextMenu={(e) => e.preventDefault()}
      />
      {onChange && <p className="roll-help">Click to add a note or take it away. Drag it to move it{drums ? '' : ', or its end to stretch it'}. Shift-click strikes it several times. Pull its bar at the bottom up or down for loudness.</p>}
    </div>
  )
}
