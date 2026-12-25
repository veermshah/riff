import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { layout, stepSeconds, totalSteps, type Lane, type Project, type Take } from '@shared/project'
import { fullTune, STEPS_PER_BAR } from '@shared/song'
import { noteName, parseKey } from '@shared/theory'
import { editNote, joinNotes, splitNote, type TakeEdits } from '@shared/vocals/edits'
import { hzToMidi } from '@shared/vocals/pitch'
import { contextFor } from '@shared/vocals/recipe'
import { takeClock } from '@shared/vocals/takeClock'
import { nearestInScale, planTune, scaleOf, type Analysis, type TunedNote } from '@shared/vocals/tune'
import type { Player } from '../hooks/usePlayer'
import { useStudio } from '../hooks/studio'
import type { Vocals } from '../hooks/useVocals'
import { getAudio } from '../lib/audioStore'
import { INK } from '../lib/colors'
import { Compare, type Side } from '../lib/compare'
import { measureTake } from '../lib/vocals'
import { CloseIcon, LeftIcon, PlayIcon, RedoIcon, RightIcon, StopIcon, UndoIcon } from './Icons'
import '../styles/pitch.css'

interface Props {
  project: Project
  lane: Lane
  take: Take
  player: Player
  vocals: Vocals
  onClose: () => void
}

const KEYS_W = 58
const RULER_H = 30
const BLACK = new Set([1, 3, 6, 8, 10])
const paper = (a: number) => `rgba(243, 239, 230, ${a})`
const cents = (n: number) => { const c = Math.round(n * 100); return Math.abs(c) < 3 ? 'in tune' : `${Math.abs(c)} cents ${c < 0 ? 'flat' : 'sharp'}` }

/** The notes of a take on a piano grid, to be moved, split and joined by hand. */
export function PitchEditor({ project, lane, take, player, vocals, onClose }: Props) {
  const { history, takes } = useStudio()
  const dialog = useRef<HTMLDialogElement>(null)
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [problem, setProblem] = useState('')
  const [progress, setProgress] = useState(0)
  /** A moment inside the chosen note, so it stays chosen when notes are split or joined. */
  const [chosen, setChosen] = useState<number | null>(null)
  const [draft, setDraft] = useState<{ at: number; pitch: number } | null>(null)
  const [cursor, setCursor] = useState(0)
  const [zoom, setZoom] = useState(110)
  const [rowH, setRowH] = useState(22)
  const [fine, setFine] = useState(false)
  const [side, setSide] = useState<Side>('tuned')
  const [withMusic, setWithMusic] = useState(true)
  const [playing, setPlaying] = useState(false)
  const compare = useMemo(() => new Compare(), [])

  // Closed before it leaves the page, so the focus goes back to where it was.
  useLayoutEffect(() => {
    const d = dialog.current!
    d.showModal()
    return () => d.close()
  }, [])

  // -- What is there ------------------------------------------------------------

  useEffect(() => {
    let gone = false
    measureTake(take.id, (d) => !gone && setProgress(d)).then((a) => !gone && setAnalysis(a), (err: Error) => !gone && setProblem(err.message))
    return () => { gone = true }
  }, [take.id])

  const stepSec = stepSeconds(project.bpm)
  const clock = useMemo(() => takeClock(take, stepSec), [take, stepSec])
  const context = useMemo(() => ({ ...contextFor(project, take), sampleRate: 48000 }), [project, take])
  const scale = scaleOf(context, take.tune)
  const spelling = parseKey(project.key)
  const nameOf = (m: number) => `${noteName(Math.round(m), spelling)}${Math.floor(Math.round(m) / 12) - 1}`

  const settled = useMemo(() => (analysis ? planTune(analysis.singing, context, take.tune, take.edits) : null), [analysis, context, take.tune, take.edits])
  const plan = useMemo(() => {
    const note = draft && settled?.notes.find((n) => draft.at >= n.from && draft.at < n.to)
    return note && analysis ? planTune(analysis.singing, context, take.tune, editNote(take.edits, note, { pitch: draft.pitch, asSung: undefined, amount: undefined })) : settled
  }, [draft, settled, analysis, context, take.tune, take.edits])
  const notes = plan?.notes ?? []
  const index = chosen === null ? -1 : notes.findIndex((n) => chosen >= n.from && chosen < n.to)
  const note = notes[index] as TunedNote | undefined
  const lands = (n: TunedNote) => n.pitch + n.amount * (n.target - n.pitch)

  // An octave of room either side of what was sung, fixed so that nothing jumps while notes move.
  const [low, high] = useMemo(() => {
    const all = (analysis?.singing.notes ?? []).map((n) => n.pitch)
    return all.length ? [Math.floor(Math.min(...all)) - 12, Math.ceil(Math.max(...all)) + 12] : [48, 72]
  }, [analysis])

  // -- Changing notes -------------------------------------------------------------

  const change = (edits: TakeEdits | undefined, done = true) => vocals.retune(take.id, { edits }, done)
  const patch = (n: TunedNote, p: Parameters<typeof editNote>[2], done = true) => change(editNote(take.edits, n, p), done)
  const moveTo = (n: TunedNote, pitch: number) => patch(n, { pitch: Math.round(pitch * 100) / 100, asSung: undefined, amount: undefined })
  const nudge = (n: TunedNote, dir: 1 | -1, by: 'scale' | 'cents' | 'octave') => {
    const at = n.edit?.asSung ? n.pitch : lands(n)
    if (by === 'octave') return moveTo(n, Math.round(at) + 12 * dir)
    if (by === 'cents') return moveTo(n, Math.round(at * 20 + dir) / 20)
    let m = Math.round(at)
    do m += dir
    while (nearestInScale(m, scale) !== m)
    moveTo(n, m)
  }
  const split = (n: TunedNote) => {
    const at = cursor > n.from + 0.05 && cursor < n.to - 0.05 ? cursor : (n.from + n.to) / 2
    change(splitNote(take.edits, n, at))
    setChosen(at + 0.01)
  }
  const join = (n: TunedNote) => {
    const next = notes[notes.indexOf(n) + 1]
    if (next) change(joinNotes(take.edits, n, next))
  }

  // -- Listening --------------------------------------------------------------------

  const { setReplacing } = player
  useEffect(() => {
    // This lane is played here instead, so both versions can be compared.
    setReplacing({ lane: lane.id, range: [0, totalSteps(project)] })
    return () => setReplacing(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setReplacing, lane.id])

  const drawn = takes.peaks[take.id]
  useEffect(() => {
    let gone = false
    void (async () => {
      if (!compare.ready) {
        const raw = await getAudio(take.id, 'raw')
        if (gone || !raw) return
        compare.setSung(raw)
      }
      const out = await getAudio(take.id, 'out')
      if (!gone && out) compare.setTuned(out)
    })()
    return () => { gone = true }
  }, [take.id, drawn, compare])

  const stop = useCallback(() => {
    compare.stop()
    player.stop()
    setPlaying(false)
  }, [compare, player.stop]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { compare.stop(); player.stop() }, [compare]) // eslint-disable-line react-hooks/exhaustive-deps
  compare.onEnd = stop

  const playFrom = async (time: number) => {
    const from = Math.max(0, time)
    setCursor(from)
    player.stop()
    compare.stop()
    const step = clock.stepAt(from)
    if (withMusic && step >= 0 && step < player.total) {
      const at = await player.play({ from: step, loop: null })
      compare.play(from, lane.volume, at === undefined ? undefined : at + (player.engine?.delay ?? 0))
    } else compare.play(from, lane.volume)
    setPlaying(true)
  }
  const flip = (to: Side) => { setSide(to); compare.setSide(to) }

  // -- The view -----------------------------------------------------------------------

  const scroller = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLCanvasElement>(null)
  const ruler = useRef<HTMLCanvasElement>(null)
  const keys = useRef<HTMLCanvasElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ w: 0, h: 0 })
  const wide = Math.max(view.w, take.duration * zoom)
  const tall = (high - low + 1) * rowH
  const yOf = useCallback((m: number) => (high - m + 0.5) * rowH, [high, rowH])

  useEffect(() => {
    const el = scroller.current!
    const ro = new ResizeObserver(() => setView({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const bars = useMemo(() => clock.marks(STEPS_PER_BAR), [clock])
  const beats = useMemo(() => clock.marks(4), [clock])
  const sections = useMemo(() => layout(project).flatMap((l) => bars.filter((b) => Math.abs(b.step - l.from) < 0.01).map((b) => ({ time: b.time, name: l.section.name }))), [project, bars])

  const draw = useCallback(() => {
    const el = scroller.current
    if (!el) return
    const { scrollLeft: sx, scrollTop: sy } = el
    const { w, h } = view
    const dpr = window.devicePixelRatio || 1
    const sheet = (c: HTMLCanvasElement | null, cw: number, ch: number) => {
      const g = c!.getContext('2d')!
      if (c!.width !== Math.round(cw * dpr) || c!.height !== Math.round(ch * dpr)) {
        c!.width = Math.round(cw * dpr)
        c!.height = Math.round(ch * dpr)
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, cw, ch)
      return g
    }
    const x = (t: number) => t * zoom - sx
    const y = (m: number) => yOf(m) - sy

    // Keys down the side
    const k = sheet(keys.current, KEYS_W, h)
    const g = sheet(grid.current, w, h)
    for (let m = low; m <= high; m++) {
      const top = y(m) - rowH / 2
      if (top > h || top < -rowH) continue
      const black = BLACK.has(((m % 12) + 12) % 12)
      k.fillStyle = black ? INK.blue : INK.paper
      k.fillRect(0, top + 0.5, KEYS_W - 3, rowH - 1)
      if (rowH >= 13) {
        k.fillStyle = black ? INK.paper : INK.blue
        k.font = `bold ${Math.min(13, rowH - 3)}px "Courier Prime", monospace`
        k.textBaseline = 'middle'
        k.fillText(nameOf(m), 7, top + rowH / 2 + 1)
      }
      // The song's notes are the light rows, so off-key singing shows.
      if (nearestInScale(m, scale) === m) {
        g.fillStyle = paper(0.1)
        g.fillRect(0, top + 0.5, w, rowH - 1)
      }
    }

    // Beats and bars
    const rule = sheet(ruler.current, w, RULER_H)
    g.setLineDash([4, 4])
    for (const [list, alpha] of [[zoom * stepSec * 4 > 14 ? beats : [], 0.22], [bars, 0.65]] as const) {
      g.strokeStyle = paper(alpha)
      for (const b of list) {
        const px = Math.round(x(b.time)) + 0.5
        if (px < 0 || px > w) continue
        g.beginPath()
        g.moveTo(px, 0)
        g.lineTo(px, h)
        g.stroke()
      }
    }
    g.setLineDash([])
    rule.fillStyle = '#07558e'
    rule.font = '12px "Courier Prime", monospace'
    rule.textBaseline = 'alphabetic'
    let after = -Infinity
    for (const b of bars) {
      const px = x(b.time)
      if (px < -40 || px > w) continue
      rule.fillRect(px, 18, 1.5, 12)
      if (px < after) continue
      const text = String(Math.round(b.step / STEPS_PER_BAR) + 1)
      rule.fillText(text, px + 5, 28)
      after = px + 14 + rule.measureText(text).width
    }
    rule.font = '14px "Shrikhand", serif'
    for (const s of sections) if (x(s.time) > -120 && x(s.time) < w) rule.fillText(s.name, x(s.time) + 1, 13)

    if (!analysis || !plan) return
    const { track, middle } = analysis.singing
    const frame = (t: number) => Math.max(0, Math.min(track.f0.length - 1, Math.round((t - track.offset) / track.hop)))
    const loud = Math.max(1e-6, ...plan.notes.map((n) => track.level![frame((n.from + n.to) / 2)]))

    // The written melody, as places to land.
    if (take.tune.followMelody && !take.tune.notes) {
      g.strokeStyle = paper(0.55)
      g.lineWidth = 1.5
      for (const t of context.guide) {
        if (x(t.to) < 0 || x(t.from) > w) continue
        const near = plan.notes.find((n) => n.to > t.from && n.from < t.to)
        const m = t.midi + (near ? 12 * Math.round((near.pitch - t.midi) / 12) : 0)
        g.strokeRect(x(t.from) + 1, y(m) - rowH / 2 + 1.5, (t.to - t.from) * zoom - 2, rowH - 3)
      }
    }

    // Notes, as thick as they are loud, where they will sound.
    for (const n of plan.notes) {
      if (x(n.to) < 0 || x(n.from) > w) continue
      const on = n === note
      const mid = y(lands(n))
      const a = frame(n.from), b = Math.max(a + 1, frame(n.to))
      const blob = (dx: number, dy: number) => {
        g.beginPath()
        const step = Math.max(1, Math.floor(3 / (track.hop * zoom)))
        const edge = (i: number) => 3 + (rowH * 0.5 - 1) * Math.sqrt(Math.min(1, track.level![i] / loud)) * Math.min(1, (i - a + 1) * track.hop / 0.02, (b - i) * track.hop / 0.02)
        for (let i = a; i <= b; i += step) g.lineTo(x(track.offset + i * track.hop) + dx, mid - edge(Math.min(i, b - 1)) + dy)
        for (let i = b; i >= a; i -= step) g.lineTo(x(track.offset + i * track.hop) + dx, mid + edge(Math.min(i, b - 1)) + dy)
        g.closePath()
        g.fill()
      }
      g.fillStyle = INK.paper
      blob(-1.5, -1.5)
      // Yellow is what you did yourself.
      g.fillStyle = on ? INK.pink : n.edit?.pitch !== undefined ? INK.yellow : n.edit?.asSung ? '#a9cce4' : '#ff9fd3'
      blob(0, 0)
      if (on) {
        g.strokeStyle = INK.paper
        g.lineWidth = 2
        g.strokeRect(x(n.from) - 2, mid - rowH / 2 - 3, (n.to - n.from) * zoom + 4, rowH + 6)
      }
    }

    // What was sung, and what it becomes.
    const trace = (color: string, width: number, at: (i: number) => number) => {
      const from = frame(sx / zoom - 0.1), to = frame((sx + w) / zoom + 0.1)
      const step = Math.max(1, Math.floor(0.8 / (track.hop * zoom)))
      g.strokeStyle = color
      g.lineWidth = width
      g.lineJoin = 'round'
      g.beginPath()
      let pen = false
      for (let i = from; i <= to; i += step) {
        if (Number.isNaN(middle[i])) { pen = false; continue }
        const px = x(track.offset + i * track.hop), py = y(at(i))
        if (pen) g.lineTo(px, py)
        else g.moveTo(px, py)
        pen = true
      }
      g.stroke()
    }
    trace(INK.yellow, 1.5, (i) => hzToMidi(track.f0[i]))
    trace(paper(0.75), 4.5, (i) => hzToMidi(track.f0[i]) + plan.curve[i])
    trace(INK.purple, 2.2, (i) => hzToMidi(track.f0[i]) + plan.curve[i])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, zoom, rowH, low, high, yOf, bars, beats, sections, analysis, plan, note, context, take.tune, stepSec])

  useLayoutEffect(draw, [draw])
  useEffect(() => void document.fonts?.ready.then(draw), [draw])

  // Start where the take is first heard, with a short take filling the window.
  const opened = useRef(false)
  const [fitted, setFitted] = useState(false)
  useEffect(() => {
    if (!settled || fitted || !view.w) return
    const rows = high - low - 15
    setZoom(Math.min(400, Math.max(view.w < 600 ? 80 : 110, (view.w - 2) / Math.max(0.5, take.duration))))
    setRowH(Math.round(Math.min(34, Math.max(20, view.h / rows))))
    setFitted(true)
  }, [settled, fitted, high, low, view, take.duration])
  useEffect(() => {
    if (!settled?.notes.length || !fitted || opened.current) return
    opened.current = true
    const from = lane.clips.find((c) => c.take === take.id)?.offset ?? 0
    const first = settled.notes.find((n) => n.to > from) ?? settled.notes[0]
    const el = scroller.current!
    el.scrollLeft = first.from * zoom - 40
    const near = settled.notes.filter((n) => n.from < first.from + view.w / zoom).map((n) => n.target).sort((a, b) => a - b)
    el.scrollTop = yOf(near[near.length >> 1]) - view.h / 2
    setCursor(first.from)
    setChosen((first.from + first.to) / 2)
  }, [settled, fitted, lane.clips, take.id, zoom, view, yOf])

  /** Zoom around a point of the view, by default its middle. */
  const zoomBy = (f: number, at = view.w / 2) => {
    const el = scroller.current!
    const next = Math.min(700, Math.max(view.w / Math.max(1, take.duration) * 0.98, 12, zoom * f))
    const t = (el.scrollLeft + at) / zoom
    setZoom(next)
    requestAnimationFrame(() => { el.scrollLeft = t * next - at })
  }
  useEffect(() => {
    const el = scroller.current!
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      zoomBy(Math.exp(-e.deltaY * 0.004), e.clientX - el.getBoundingClientRect().left)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  })

  // The line that follows the sound, or waits where it will start.
  useEffect(() => {
    let id = 0
    const place = () => {
      const at = compare.position()
      const t = at < 0 ? cursor : at
      if (line.current) line.current.style.transform = `translateX(${t * zoom}px)`
      if (at < 0) return
      const el = scroller.current!
      if (t * zoom > el.scrollLeft + view.w * 0.92 || t * zoom < el.scrollLeft) el.scrollLeft = t * zoom - view.w * 0.1
      id = requestAnimationFrame(place)
    }
    place()
    return () => cancelAnimationFrame(id)
  }, [playing, cursor, zoom, view.w, compare])

  // -- Hands -------------------------------------------------------------------------

  const pick = (n: TunedNote | undefined, look = true) => {
    if (!n) return
    setChosen((n.from + n.to) / 2)
    if (!playing) setCursor(n.from)
    if (!look) return
    const el = scroller.current!
    if (n.from * zoom < el.scrollLeft + 20 || n.to * zoom > el.scrollLeft + view.w - 20) el.scrollLeft = n.from * zoom - view.w * 0.3
    if (yOf(n.target) < el.scrollTop + rowH || yOf(n.target) > el.scrollTop + view.h - rowH) el.scrollTop = yOf(n.target) - view.h / 2
  }

  const drag = useRef<{ note: TunedNote; y: number; from: number; moved: boolean } | null>(null)
  const grab = (n: TunedNote) => (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { note: n, y: e.clientY, from: n.edit?.asSung ? n.pitch : lands(n), moved: false }
    pick(n, false)
    if (!playing) setCursor(Math.max(0, (e.clientX - scroller.current!.getBoundingClientRect().left + scroller.current!.scrollLeft) / zoom))
  }
  const pull = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || (!d.moved && Math.abs(e.clientY - d.y) < 5)) return
    d.moved = true
    const m = d.from + (d.y - e.clientY) / rowH
    const pitch = Math.min(high, Math.max(low, fine || e.altKey ? Math.round(m * 50) / 50 : nearestInScale(m, scale)))
    setDraft({ at: (d.note.from + d.note.to) / 2, pitch })
  }
  const letGo = () => {
    const d = drag.current
    drag.current = null
    if (d?.moved && draft) moveTo(d.note, draft.pitch)
    setDraft(null)
  }

  const onKey = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey
    // Undo and redo are the app's; everything else belongs to this window.
    if (mod && e.key.toLowerCase() === 'z') return
    e.stopPropagation()
    const el = e.target as HTMLElement
    if (mod || (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'range' && e.key.startsWith('Arrow'))) return
    const own = el.tagName === 'INPUT' || (el.tagName === 'BUTTON' && !el.classList.contains('pe-note'))
    const run: Record<string, (() => void) | undefined> = {
      ArrowLeft: () => pick(notes[Math.max(0, index - 1)]),
      ArrowRight: () => pick(notes[Math.min(notes.length - 1, index + 1)]),
      ArrowUp: note && (() => nudge(note, 1, e.altKey || fine ? 'cents' : e.shiftKey ? 'octave' : 'scale')),
      ArrowDown: note && (() => nudge(note, -1, e.altKey || fine ? 'cents' : e.shiftKey ? 'octave' : 'scale')),
      ' ': own ? undefined : () => (playing ? stop() : void playFrom(cursor)),
      s: note && (() => split(note)),
      j: note && (() => join(note)),
      a: note && (() => patch(note, { asSung: !note.edit?.asSung })),
      Backspace: note && (() => patch(note, null)),
      Delete: note && (() => patch(note, null)),
      b: () => flip(side === 'tuned' ? 'sung' : 'tuned'),
      '+': () => zoomBy(1.4),
      '=': () => zoomBy(1.4),
      '-': () => zoomBy(1 / 1.4)
    }
    const act = run[e.key.length === 1 ? e.key.toLowerCase() : e.key]
    if (!act) return
    e.preventDefault()
    act()
  }
  // The chosen note has the focus, so the arrow keys and a screen reader follow it.
  useEffect(() => {
    const el = document.activeElement
    if (el === dialog.current || el?.classList.contains('pe-note')) dialog.current?.querySelector<HTMLElement>('.pe-note[tabindex="0"]')?.focus({ preventScroll: true })
  }, [index])

  const tune = fullTune(take.tune)
  const working = vocals.work.take === take.id ? vocals.work.text : ''

  return (
    <dialog ref={dialog} className="pitch-editor" aria-label={`Notes of ${take.name}`} onKeyDown={onKey} onClose={onClose} onCancel={(e) => { e.preventDefault(); onClose() }}>
      <div className="pe-bar">
        <button className={`play${playing ? ' on' : ''}`} onClick={() => (playing ? stop() : void playFrom(cursor))} disabled={!analysis} aria-label={playing ? 'Stop' : 'Play'} title="Play from the line (Space)">{playing ? <StopIcon /> : <PlayIcon />}</button>
        <div className="seg" role="group" aria-label="Listen to">
          <button className={side === 'sung' ? 'on' : ''} aria-pressed={side === 'sung'} title="Switch any time, also while it plays (B). Both are equally loud" onClick={() => flip('sung')}>As sung</button>
          <button className={side === 'tuned' ? 'on' : ''} aria-pressed={side === 'tuned'} title="Switch any time, also while it plays (B). Both are equally loud" onClick={() => flip('tuned')}>Tuned</button>
        </div>
        <label className="check"><input type="checkbox" checked={withMusic} onChange={(e) => { setWithMusic(e.target.checked); if (playing) stop() }} /> With the music</label>
        <span className="pe-work" role="status">{working}</span>
        <span className="spacer" />
        <button className="icon" onClick={history.undo} disabled={!history.canUndo} title="Undo (Ctrl+Z)" aria-label="Undo"><UndoIcon /></button>
        <button className="icon" onClick={history.redo} disabled={!history.canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo"><RedoIcon /></button>
        <div className="stepper pe-zoom">
          <button onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out" title="Zoom out (−)">−</button>
          <span>Zoom</span>
          <button onClick={() => zoomBy(1.4)} aria-label="Zoom in" title="Zoom in (+)">+</button>
          <input type="range" min={11} max={40} value={rowH} aria-label="Row height" title="Row height" onChange={(e) => setRowH(+e.target.value)} />
        </div>
        <button className="icon" onClick={onClose} title="Close (Esc)" aria-label="Close"><CloseIcon /></button>
      </div>

      <div className="pe-body">
        <canvas ref={keys} className="pe-keys" style={{ width: KEYS_W, height: view.h }} aria-hidden="true" />
        <canvas ref={ruler} className="pe-ruler" style={{ width: view.w, height: RULER_H }} aria-hidden="true" title="Click to play from here"
          onClick={(e) => void playFrom((e.nativeEvent.offsetX + scroller.current!.scrollLeft) / zoom)} />
        <div ref={scroller} className="pe-scroll" onScroll={draw}>
          <div className="pe-space" style={{ width: wide, height: tall }} onClick={(e) => { if (e.target === e.currentTarget) void playFrom(e.nativeEvent.offsetX / zoom) }}>
            <canvas ref={grid} className="pe-grid" style={{ width: view.w, height: view.h }} aria-hidden="true" />
            {notes.map((n, i) => (
              <button
                key={n.from} className="pe-note" tabIndex={i === Math.max(0, index) ? 0 : -1} aria-current={i === index || undefined}
                aria-label={`Note ${i + 1} of ${notes.length}: ${nameOf(lands(n))}, sung ${cents(n.pitch - Math.round(n.pitch))}${n.edit ? ', changed by you' : ''}`}
                style={{ left: n.from * zoom, width: Math.max(8, (n.to - n.from) * zoom), top: yOf(lands(n)) - Math.max(rowH, 26) / 2, height: Math.max(rowH, 26) }}
                onPointerDown={grab(n)} onPointerMove={pull} onPointerUp={letGo} onPointerCancel={() => { drag.current = null; setDraft(null) }}
                onFocus={() => { if (i !== index) setChosen((n.from + n.to) / 2) }}
              />
            ))}
            <div ref={line} className="playhead" aria-hidden="true" />
          </div>
        </div>
        {!analysis && <p className="pe-wait">{problem || `Finding your notes… ${Math.round(progress * 100)}%`}</p>}
        {analysis && !notes.length && <p className="pe-wait">There is no singing in this take that has a pitch.</p>}
      </div>

      <div className="pe-foot">
        {note ? (
          <>
            <div className="pe-what">
              <div className="pe-walk">
                <button className="icon" onClick={() => pick(notes[index - 1])} disabled={index < 1} aria-label="Previous note" title="Previous note (←)"><LeftIcon /></button>
                <button className="icon" onClick={() => pick(notes[index + 1])} disabled={index >= notes.length - 1} aria-label="Next note" title="Next note (→)"><RightIcon /></button>
              </div>
              <strong>{note.edit?.asSung ? nameOf(note.pitch) : nameOf(lands(note))}</strong>
              <span>
                Sung {nameOf(note.pitch)}, {cents(note.pitch - Math.round(note.pitch))}.{' '}
                {note.edit?.asSung ? 'Left as you sang it.' : note.by === 'hand' ? 'Moved by you.' : !take.tune.on ? 'Autotune is off, so it stays.' : note.by === 'melody' ? 'Pulled to the melody.' : 'Pulled to the nearest note.'}
                {note.vibrato && note.vibrato.depth > 12 ? ` Vibrato of ${Math.round(note.vibrato.depth)} cents.` : ''}
              </span>
            </div>
            <div className="pe-tools">
              <div className="stepper">
                <button onClick={() => nudge(note, -1, fine ? 'cents' : 'scale')} aria-label="Lower" title="Lower (↓). With Alt: a little">↓</button>
                <button onClick={() => nudge(note, 1, fine ? 'cents' : 'scale')} aria-label="Higher" title="Higher (↑). With Alt: a little">↑</button>
              </div>
              <button className={`toggle${fine ? ' on' : ''}`} aria-pressed={fine} onClick={() => setFine(!fine)} title="Move notes freely instead of from note to note (hold Alt)">Fine</button>
              <button onClick={() => split(note)} title="Cut it in two at the line, or in the middle (S)">Split</button>
              <button onClick={() => join(note)} disabled={index >= notes.length - 1} title="Make one note of this and the next (J)">Join with next</button>
              <button className={`toggle${note.edit?.asSung ? ' on' : ''}`} aria-pressed={!!note.edit?.asSung} onClick={() => patch(note, { asSung: !note.edit?.asSung })} title="Don't touch this note at all (A)">As I sang it</button>
              <button onClick={() => patch(note, null)} disabled={!note.edit} title="Forget what you changed about it (Delete)">Reset</button>
            </div>
            <div className="pe-dials">
              <label>Amount<input type="range" min={0} max={1} step={0.05} disabled={!!note.edit?.asSung} value={note.amount} onChange={(e) => patch(note, { amount: +e.target.value }, false)} /></label>
              <label>Vibrato<input type="range" min={0} max={2} step={0.05} disabled={!!note.edit?.asSung} value={note.edit?.vibrato ?? tune.vibrato} onChange={(e) => patch(note, { vibrato: +e.target.value }, false)} /></label>
            </div>
          </>
        ) : <p className="pe-hint">Drag a note up or down to change it. Click beside the notes to play from there.</p>}
        <p className="pe-legend"><i className="sung" /> what you sang <i className="tuned" /> what you hear <i className="mine" /> moved by you</p>
      </div>
    </dialog>
  )
}
