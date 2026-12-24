import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cutClips, layout, stepSeconds, totalSteps, type Placed, type Project } from '@shared/project'
import { contextKey, openContext, type AudioPrefs } from '../lib/audioDevices'
import { Engine, type PlayOptions } from '../lib/engine'
import type { Range } from '../lib/sequencer'

/** Playback of the open song: transport, solo, and which place on the timeline is selected. */
export function usePlayer(project: Project, prefs: AudioPrefs) {
  const [engine, setEngine] = useState<Engine | null>(null)
  const [playing, setPlaying] = useState(false)
  const [solo, setSolo] = useState<ReadonlySet<string>>(new Set())
  const [slotId, setSlotId] = useState(project.slots[0]?.id ?? '')
  /** Where playback starts from (steps). */
  const [cursor, setCursor] = useState(0)
  /** A stretch picked out on the timeline, for looping or recording over. */
  const [region, setRegionState] = useState<Range | null>(null)
  // A song that is still one loop goes round; an arrangement plays through.
  const [looping, setLoopingState] = useState(project.slots.length === 1)
  /** A stretch of a lane that is being sung over, so the old take keeps quiet. */
  const [replacing, setReplacing] = useState<{ lane: string; range: Range } | null>(null)
  /** While you record, the song has to run straight on. */
  const [locked, setLockedState] = useState(false)
  const lock = useRef(false)
  const setLocked = useCallback((on: boolean) => {
    lock.current = on
    setLockedState(on)
  }, [])
  const placed = useMemo(() => layout(project), [project])
  const total = totalSteps(project)
  const slot: Placed = placed.find((l) => l.slot.id === slotId) ?? placed[0]
  const loopRange = useMemo<Range>(() => region ?? [slot.from, slot.to], [region, slot.from, slot.to])

  const now = useRef({ slot, cursor, region, looping, loopRange, engine, placed, total })
  now.current = { slot, cursor, region, looping, loopRange, engine, placed, total }

  const audioKey = contextKey(prefs)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  useEffect(() => {
    openContext(prefsRef.current)
    const e = new Engine()
    setEngine(e)
    const off = e.onChange(() => setPlaying(e.playing))
    // Start audio on the first click or key press anywhere, so it is already
    // running by the time the first note is played.
    const unlock = () => e.unlock()
    window.addEventListener('pointerdown', unlock, true)
    window.addEventListener('keydown', unlock, true)
    return () => {
      off()
      window.removeEventListener('pointerdown', unlock, true)
      window.removeEventListener('keydown', unlock, true)
      e.dispose()
      setPlaying(false)
    }
  }, [audioKey])

  const heard = useMemo(() => (replacing
    ? { ...project, lanes: project.lanes.map((l) => (l.id === replacing.lane ? { ...l, clips: cutClips(l.clips, ...replacing.range, stepSeconds(project.bpm)) } : l)) }
    : project), [project, replacing])
  useEffect(() => engine?.setProject(heard), [engine, heard])
  // A deleted track can't be the only one you hear.
  const channels = [...project.parts, ...project.lanes].map((x) => x.id).join(' ')
  const soloed = useMemo<ReadonlySet<string>>(() => new Set(channels.split(' ').filter((id) => solo.has(id))), [channels, solo])
  useEffect(() => engine?.setSolo(soloed), [engine, soloed])

  const play = useCallback(async (opts: PlayOptions = {}) => {
    const { engine, cursor, looping, loopRange, total } = now.current
    const inside = cursor >= loopRange[0] && cursor < loopRange[1]
    const from = looping && !inside ? loopRange[0] : cursor >= total ? 0 : cursor
    return engine?.play({ from, loop: looping ? loopRange : null, ...opts })
  }, [])

  const stop = useCallback(() => now.current.engine?.stop(), [])

  const toggle = useCallback(() => {
    if (now.current.engine?.playing) stop()
    else void play()
  }, [play, stop])

  /** Go to a moment in the song; the section there becomes the selected one. */
  const jump = useCallback((step: number) => {
    if (lock.current) return
    const { placed, engine, total } = now.current
    const at = Math.max(0, Math.min(total - 1, Math.round(step)))
    const l = placed.find((x) => at >= x.from && at < x.to)
    if (l) setSlotId(l.slot.id)
    setCursor(at)
    if (engine?.playing) engine.seek(at)
  }, [])

  const select = useCallback((id: string) => {
    const l = now.current.placed.find((x) => x.slot.id === id)
    if (!l || lock.current) return
    setRegionState(null)
    setSlotId(id)
    setCursor(l.from)
    const { engine, looping } = now.current
    if (engine?.playing) {
      if (looping) engine.setLoop([l.from, l.to])
      engine.seek(l.from)
    }
  }, [])

  const setRegion = useCallback((r: Range | null) => {
    if (lock.current) return
    setRegionState(r)
    if (r) setCursor(r[0])
  }, [])

  const setLooping = useCallback((on: boolean) => { if (!lock.current) setLoopingState(on) }, [])

  // The looped stretch can move, grow or shrink while it plays.
  useEffect(() => {
    if (!engine?.playing || replacing || locked) return
    engine.setLoop(looping ? loopRange : null)
    const at = engine.position()
    if (looping && at >= 0 && (at < loopRange[0] || at >= loopRange[1])) engine.seek(loopRange[0])
  }, [engine, looping, loopRange, replacing, locked])

  // Shortening the song can leave these past its end.
  useEffect(() => {
    if (cursor >= total) setCursor(0)
    if (region && region[1] > total) setRegionState(null)
  }, [cursor, region, total])

  const toggleSolo = useCallback((id: string) => setSolo((s) => {
    const next = new Set(s)
    if (!next.delete(id)) next.add(id)
    return next
  }), [])

  /** Position in the whole song (steps, fractional), or -1. */
  const position = useCallback(() => now.current.engine?.position() ?? -1, [])

  /** Position inside the selected section, wherever on the timeline it is playing; -1 when it isn't. */
  const sectionPosition = useCallback(() => {
    const { engine, placed, slot } = now.current
    const at = engine?.position() ?? -1
    if (at < 0) return -1
    const here = placed.find((l) => at >= l.from && at < l.to)
    return here?.section.id === slot.section.id ? at - here.from : -1
  }, [])

  return {
    engine, playing, solo: soloed, toggleSolo, locked, setLocked, placed, slot, section: slot.section, total, cursor, region, setRegion,
    looping, setLooping, loopRange, setReplacing, play, stop, toggle, select, jump, position, sectionPosition
  }
}

export type Player = ReturnType<typeof usePlayer>

/** Re-render only when a playback position moves on by a whole step. */
export function usePlayStep(engine: Engine | null, position: () => number): number {
  const [step, setStep] = useState(-1)
  useEffect(() => {
    if (!engine) return
    const update = () => setStep(Math.floor(position()))
    update()
    return engine.onFrame(update)
  }, [engine, position])
  return step
}
