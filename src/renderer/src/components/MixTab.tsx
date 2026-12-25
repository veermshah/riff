import { useCallback, useEffect, useRef, useState } from 'react'
import { useStudio } from '../hooks/studio'
import { useMixCheck } from '../hooks/useMixCheck'
import { balanceLevels } from '../lib/balance'
import { audible } from '../lib/board'
import '../styles/mix.css'
import { FeedbackPanel } from './FeedbackPanel'
import { MasterPanel } from './mix/MasterPanel'
import { ReferencePanel } from './mix/ReferencePanel'
import { Strip, toFader, type Item } from './mix/Strip'

/** Levels, tone, space and the final master. */
export function MixTab() {
  const { project, player, edit, selected, latest, work, working } = useStudio()
  const items: Item[] = [...project.lanes.map((x) => ({ kind: 'lane' as const, x })), ...project.parts.map((x) => ({ kind: 'part' as const, x }))]
  const [open, setOpen] = useState<string | null>(items.some((i) => i.x.id === selected && i.kind === 'lane') ? selected : null)
  const [mastered, setMastered] = useState(false)
  const mix = useMixCheck()
  const { engine } = player

  // One clock moves every meter, straight on the page: sixteen of them redrawn by React would stutter.
  const bars = useRef(new Map<string, HTMLElement>())
  const bar = useCallback((id: string, el: HTMLElement | null) => {
    if (el) bars.current.set(id, el)
    else bars.current.delete(id)
  }, [])
  useEffect(() => {
    if (!engine) return
    let id = 0
    const shown = new Map<string, number>()
    const tick = () => {
      let moving = engine.playing
      for (const [key, el] of bars.current) {
        const v = Math.max(engine.level(key), (shown.get(key) ?? 0) * 0.88)
        shown.set(key, v < 0.0005 ? 0 : v)
        el.style.transform = `scaleX(${toFader(v)})`
        if (v >= 0.0005) moving = true
      }
      id = moving ? requestAnimationFrame(tick) : 0
    }
    const start = () => { if (!id) id = requestAnimationFrame(tick) }
    start()
    const off = engine.onChange(start)
    return () => {
      off()
      cancelAnimationFrame(id)
    }
  }, [engine])

  const listen = async (on: boolean) => {
    // Mastered playback needs to know how far the song has to go.
    if (on && (!mix.check || mix.stale) && !(await mix.run())) return
    setMastered(on)
  }

  const level = () => work('Listening to each instrument…', async (control) => {
    const song = latest.current
    const set = new Map((await balanceLevels(song, undefined, control)).parts.map((x) => [x.id, x]))
    // Only the levels: anything else may have been changed while Riff was listening.
    edit((p) => ({ ...p, parts: p.parts.map((x) => {
      const to = set.get(x.id)
      if (!to) return x
      const { gain: _g, ...mix } = x.mix ?? {}
      return { ...x, volume: to.volume, mix: { ...mix, ...(to.mix?.gain ? { gain: to.mix.gain } : {}) } }
    }) }))
    return 'Levels set. Undo brings the old ones back.'
  }, true)

  return (
    <>
      <MasterPanel mix={mix} mastered={mastered} onMastered={(on) => void listen(on)} />
      <div className="sheet">
        <main className="arrange">
          {project.bandMuted && project.parts.length > 0 && (
            <p className="mix-note">The instruments are switched off for the whole song. <button className="link" onClick={() => edit((p) => ({ ...p, bandMuted: false }))}>Switch them on</button></p>
          )}
          {project.parts.length > 1 && (
            <div className="setup-row mix-balance">
              <button disabled={!!working} onClick={() => void level()}>Balance the instruments</button>
              <span>Riff plays each one alone, measures it and sets its level. Your voice and other settings stay as they are.</span>
            </div>
          )}
          {items.length ? (
            <div className="strips">
              {items.map((item) => (
                <Strip
                  key={item.x.id}
                  item={item}
                  heard={audible(project, item.x, player.solo)}
                  open={open === item.x.id}
                  onOpen={() => setOpen(open === item.x.id ? null : item.x.id)}
                  bar={bar}
                />
              ))}
            </div>
          ) : <p className="mix-note">There is nothing to mix yet. Add an instrument in Arrange or sing in Record.</p>}
          <ReferencePanel mix={mix} mastered={mastered} />
          <FeedbackPanel />
        </main>
      </div>
    </>
  )
}
