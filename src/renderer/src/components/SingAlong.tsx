import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from '@shared/project'
import { isFast, singPlan, type SungLine } from '@shared/singPlan'
import { STEPS_PER_BAR } from '@shared/song'
import type { Player } from '../hooks/usePlayer'
import { INK } from '../lib/colors'
import '../styles/singalong.css'

interface Props {
  project: Project
  player: Player
  /** Null when there is a melody already, or no way to write one now. */
  onWriteMelody: (() => void) | null
  onEditLyrics: () => void
}

/** Beats counted down before a line that comes after a pause. */
const COUNTDOWN = 3
/** Steps the strip shows before and after now. */
const BEHIND = 5
const AHEAD = 43

/** The words in time with the music: each one lights up when it is sung, and a strip shows what is coming, how long and how high. */
export function SingAlong({ project, player, onWriteMelody, onEditLyrics }: Props) {
  const lines = useMemo(() => singPlan(project), [project])
  const [at, setAt] = useState(0)
  const words = useRef<HTMLParagraphElement>(null)
  const dots = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const { engine, position, cursor, playing } = player

  useEffect(() => {
    let shown = -1
    const look = () => {
      const here = engine?.approach() ?? position()
      const step = here === -1 && !playing ? cursor : here
      let i = lines.findIndex((l) => step < l.to)
      if (i < 0) i = lines.length
      if (i !== shown) setAt(shown = i)
      draw(canvas.current, lines, step)
      const line = lines[i]
      if (!line) return
      light(words.current, line, i, step)
      const pause = line.from - (lines[i - 1]?.to ?? -STEPS_PER_BAR)
      const beats = Math.ceil((line.from - step) / 4)
      if (dots.current) dots.current.textContent = pause >= 6 && beats >= 1 && beats <= COUNTDOWN ? '●'.repeat(beats) : ''
    }
    look()
    const off = engine?.onFrame(look)
    const ro = new ResizeObserver(look)
    if (canvas.current) ro.observe(canvas.current)
    return () => { off?.(); ro.disconnect() }
  }, [engine, position, cursor, lines, playing, at])

  if (!lines.length) return null
  const line = lines[at]
  const next = lines[at + 1]
  return (
    <div className="singalong">
      <div className="sing-text">
        <span className="sing-count" ref={dots} aria-hidden="true" />
        {line ? (
          <p className="now" ref={words} data-line={at}>
            {line.words.map((w, k) => (
              <Fragment key={k}>
                <span className="sing-word">
                  {line.syllables.map((s, i) => (s.word === k && s.text ? <span key={i} data-i={i}>{s.text}</span> : null))}
                  {!line.syllables.some((s) => s.word === k && s.text) && w}
                </span>{' '}
              </Fragment>
            ))}
          </p>
        ) : <p className="now">♪</p>}
        {next && <p>{next.text}</p>}
      </div>
      <canvas ref={canvas} role="img" aria-label="When each word is sung" />
      {line && isFast(line) ? (
        <p className="sing-hint fast">This line is fast: {line.syllables.length} syllables where about {line.room} fit. <button className="link" onClick={onEditLyrics}>Make it easier to sing</button></p>
      ) : line && !line.onMelody && onWriteMelody ? (
        <p className="sing-hint">Riff suggests this rhythm. <button className="link" onClick={onWriteMelody}>Write a melody</button> to see the notes too.</p>
      ) : null}
    </div>
  )
}

/** Fill the syllables of the line up to now. */
function light(el: HTMLElement | null, line: SungLine, index: number, step: number) {
  if (!el || el.dataset.line !== String(index)) return
  for (const s of el.querySelectorAll<HTMLElement>('[data-i]')) {
    const { from, to } = line.syllables[Number(s.dataset.i)]
    const done = Math.max(0, Math.min(1, (step - from) / (to - from)))
    s.style.setProperty('--done', `${(done * 100).toFixed(1)}%`)
    s.classList.toggle('on', step >= from && step < to)
  }
}

/** The strip: every syllable as a block, as long as it is held and as high as its note, moving towards the line where you sing it. */
function draw(el: HTMLCanvasElement | null, lines: SungLine[], step: number) {
  const g = el?.getContext('2d')
  if (!el || !g || !el.clientWidth) return
  const dpr = window.devicePixelRatio || 1
  const [w, h] = [el.clientWidth, el.clientHeight]
  if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
    el.width = Math.round(w * dpr)
    el.height = Math.round(h * dpr)
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, w, h)
  const ahead = w < 520 ? AHEAD * 0.6 : AHEAD
  const px = w / (BEHIND + ahead)
  const x = (s: number) => (s - step + BEHIND) * px
  const [from, to] = [step - BEHIND, step + ahead]

  for (let s = Math.ceil(Math.max(0, from) / 4) * 4; s < to; s += 4) {
    const bar = s % STEPS_PER_BAR === 0
    g.fillStyle = bar ? INK.blue : 'rgba(10, 109, 179, 0.25)'
    g.fillRect(Math.round(x(s)), bar ? 0 : h - 9, 1, bar ? h : 9)
    if (bar) {
      g.font = '12px "Courier Prime", monospace'
      g.fillText(String(s / STEPS_PER_BAR + 1), x(s) + 4, 11)
    }
  }

  const near = lines.filter((l) => l.to > from - 32 && l.from < to + 32)
  const pitches = near.flatMap((l) => l.syllables.flatMap((s) => (s.midi === null ? [] : [s.midi])))
  const [low, high] = [Math.min(...pitches), Math.max(...pitches)]
  const [top, tall] = [32, 12]
  const y = (midi: number | null) => (midi === null || high === low ? (top + h - tall - 8) / 2 : top + (1 - (midi - low) / (high - low)) * (h - top - tall - 6))
  g.font = 'bold 15px "Courier Prime", monospace'
  for (const l of near) {
    let edge = -Infinity
    l.syllables.forEach((s, i) => {
      if (s.to < from || s.from > to) return
      const [a, b] = [x(s.from), Math.max(x(s.from) + 4, x(s.to) - 2)]
      const t = y(s.midi)
      const on = step >= s.from && step < s.to
      g.fillStyle = INK.pink
      g.globalAlpha = s.to <= step ? 0.35 : 1
      g.beginPath()
      g.roundRect(a, t, b - a, tall, 4)
      g.fill()
      if (on) {
        g.fillStyle = INK.purple
        g.beginPath()
        g.roundRect(a, t, Math.max(4, x(step) - a), tall, 4)
        g.fill()
      }
      const joined = l.syllables[i + 1]?.word === s.word && l.syllables[i + 1].text
      const text = joined ? `${s.text}-` : s.text
      if (text) {
        // Quick words push each other along instead of overlapping.
        const at = Math.max(a, edge)
        g.fillStyle = on ? INK.purple : INK.blue
        g.fillText(text, at, t - 5)
        edge = at + g.measureText(text).width + 4
      }
      g.globalAlpha = 1
    })
  }
  g.fillStyle = INK.purple
  g.fillRect(BEHIND * px - 1, 0, 2.5, h)
}
