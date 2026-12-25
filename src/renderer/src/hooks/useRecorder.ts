import { useCallback, useEffect, useRef, useState } from 'react'
import { newTakeId, stepSeconds, type Project } from '@shared/project'
import { STEPS_PER_BAR } from '@shared/song'
import { peak } from '@shared/dsp/level'
import { latencyKey, nativeContext, reportedLatency, type AudioPrefs } from '../lib/audioDevices'
import type { StoredAudio } from '../lib/audio'
import { getAudio } from '../lib/audioStore'
import { takeIsSaved } from '../lib/library'
import { Mic, MicMovedOn, type Chunk } from '../lib/mic'
import type { Range } from '../lib/sequencer'
import { melodyOnClock } from '../lib/liveMelody'
import { recoverDraft, Tape, TakeWriter } from '../lib/takeWriter'
import type { Player } from './usePlayer'
import type { Vocals } from './useVocals'

export type RecPhase = 'idle' | 'opening' | 'countin' | 'recording' | 'saving'

/** Audio kept from before a take starts and after it should end, for breaths and crossfades. */
const PRE = 0.5
const POST = 0.35

interface Args {
  latest: React.RefObject<Project>
  player: Player
  prefs: AudioPrefs
  vocals: Vocals
  flash: (msg: string) => void
  onDevices: () => void
  /** Resolves to false when another window is working on this song. */
  hold: () => Promise<boolean>
}

// Through speakers, hearing yourself would howl.
const monitorLevel = (p: AudioPrefs) => (p.monitor && p.listening === 'headphones' ? p.voiceVolume : 0)

interface Session {
  lane?: string
  range: Range
  loop: boolean
  /** Audio-clock time the range is sung at (delay included), and how long it is. */
  sung: number
  seconds: number
  stepSec: number
  tape: Tape
  writer: TakeWriter | null
  writerFrame: number
  id: string
  pass: number
  /** Audio-clock time to stop at. */
  until: number
  gaps: number
  clock: { wall: number; audio: number }
  timer: number
  saving: Promise<unknown>
}

/** Recording your voice against the song. */
export function useRecorder({ latest, player, prefs, vocals, flash, onDevices, hold }: Args) {
  const [phase, setPhase] = useState<RecPhase>('idle')
  const [beat, setBeat] = useState(0)
  const [takes, setTakes] = useState(0)
  const [error, setError] = useState('')
  const [micOn, setMicOn] = useState(false)
  const mic = useRef<Mic | null>(null)
  const session = useRef<Session | null>(null)
  /** Loudest sample since the meter last looked. */
  const level = useRef(0)
  const args = useRef({ player, prefs, vocals, phase })
  args.current = { player, prefs, vocals, phase }
  const open = useRef(true)

  // Nothing may move the song while you sing to it.
  const busy = phase !== 'idle'
  const { setLocked } = player
  useEffect(() => setLocked(busy), [busy, setLocked])
  const waiting = useRef<(() => void)[]>([])
  useEffect(() => { if (!busy) waiting.current.splice(0).forEach((go) => go()) }, [busy])
  /** Resolves once nothing is being recorded. */
  const whenIdle = useCallback(() => new Promise<void>((go) => {
    if (args.current.phase === 'idle') go()
    else waiting.current.push(go)
  }), [])

  const getMic = useCallback(() => (mic.current ??= new Mic()), [])

  const openMic = useCallback(async () => {
    const m = getMic()
    m.onChunk = (c) => {
      level.current = Math.max(level.current, peak(c.data))
      const s = session.current
      if (s) hear(s, c)
    }
    m.onGap = () => { if (session.current) session.current.gaps++ }
    m.onLost = () => {
      setMicOn(false)
      setError('The microphone was disconnected. Everything up to that moment is kept.')
      if (session.current) void finish(true)
      m.close()
    }
    await m.open(args.current.prefs)
    m.setMonitor(monitorLevel(args.current.prefs))
    setMicOn(true)
    onDevices()
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getMic, onDevices])

  const closeMic = useCallback(() => {
    mic.current?.close()
    level.current = 0
    setMicOn(false)
  }, [])

  // Other device settings mean opening it again.
  const micKey = [prefs.input, prefs.listening, prefs.sampleRate, prefs.buffer].join('|')
  useEffect(() => {
    if (mic.current?.active && !session.current) void openMic().catch((err: Error) => {
      if (err instanceof MicMovedOn) return
      closeMic()
      setError(err.message)
    })
  }, [micKey, player.engine, openMic, closeMic])
  useEffect(() => mic.current?.setChannel(prefs.channel), [prefs.channel])
  useEffect(() => mic.current?.setMonitor(monitorLevel(prefs)), [prefs])
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
      window.clearInterval(session.current?.timer)
      session.current = null
      mic.current?.close()
      waiting.current.splice(0).forEach((go) => go())
    }
  }, [])

  /** The safety copy can go once the song on disk has the take. */
  const letGo = (id: string, forget: () => Promise<void>) =>
    void takeIsSaved(latest.current.id, id, () => open.current).then((ok) => { if (ok) void forget() })

  const hear = (s: Session, c: Chunk) => {
    s.tape.add(c)
    s.writer?.add(c)
  }

  const frameOf = (time: number) => Math.round(time * getMic().sampleRate)

  /** Start keeping a copy on disk of the pass that is about to be sung. */
  const startWriter = (s: Session) => {
    const { sampleRate } = getMic()
    const from = s.sung + s.pass * s.seconds
    const pre = Math.min(PRE, s.range[0] * s.stepSec)
    s.id = newTakeId()
    s.writerFrame = frameOf(from - pre)
    s.writer = new TakeWriter({
      id: s.id, song: latest.current.id, title: latest.current.title, lane: s.lane, sampleRate,
      start: s.range[0] - pre / s.stepSec, frame: s.writerFrame, range: s.range
    })
    // What was captured before the writer existed.
    const missed = s.tape.slice(s.writerFrame, s.tape.end)
    if (missed.length) s.writer.add({ frame: s.writerFrame, data: missed })
  }

  /** Cut one pass out of the tape and make it a take. */
  const keepPass = (s: Session, end: number) => {
    const { sampleRate } = getMic()
    const pre = Math.min(PRE, s.range[0] * s.stepSec)
    const from = s.writerFrame
    const data = s.tape.slice(from, Math.min(frameOf(end + POST), s.tape.end))
    const { writer, id, lane } = s
    const start = s.range[0] - pre / s.stepSec
    const heardTo = Math.min(s.range[1], s.range[0] + (end - (s.sung + s.pass * s.seconds)) / s.stepSec)
    const range: Range = [s.range[0], heardTo]
    s.saving = s.saving.then(async () => {
      if (data.length < sampleRate * 0.3 || peak(data) < 0.004) {
        await writer?.finish()
        if (!s.loop) setError("I didn't hear anything. Check the microphone in Audio setup, then try again.")
        return
      }
      const audio: StoredAudio = { sampleRate, channels: [data] }
      const kept = await args.current.vocals.keepRecording(audio, start, { id, lane: s.lane ?? lane, range })
      s.lane = kept.lane
      // The pass before keeps quiet while the next one is sung.
      if (session.current === s) args.current.player.setReplacing({ lane: kept.lane, range: s.range })
      setTakes((n) => n + 1)
      if (writer && kept.stored) letGo(id, () => writer.finish())
    }).catch((err) => setError(err instanceof Error ? err.message : String(err)))
  }

  const finish = async (keep: boolean) => {
    const s = session.current
    if (!s) return
    session.current = null
    window.clearInterval(s.timer)
    const { player } = args.current
    player.stop()
    getMic().setMelody(null)
    player.setReplacing(null)
    player.engine?.setMusicVolume(1)
    const sungTo = s.sung + s.pass * s.seconds
    const end = Math.min(s.until, s.tape.end / getMic().sampleRate)
    if (keep && end - sungTo > 0.3) {
      setPhase('saving')
      keepPass(s, end)
    } else void s.writer?.finish()
    await s.saving
    setPhase('idle')
    if (s.gaps > 0) flash(`${s.gaps} dropout${s.gaps > 1 ? 's' : ''} while recording. Close other apps or pick a safer latency in Audio setup.`)
  }

  const start = useCallback(async (opts: { range: Range; loop: boolean; lane?: string }) => {
    const { player, prefs } = args.current
    if (session.current || !player.engine) return
    setError('')
    setTakes(0)
    setPhase('opening')
    player.stop()
    let m: Mic
    try {
      if (!(await hold())) throw new Error('This song is open in another window. Choose “Use it here” at the top first.')
      m = getMic().isOpen ? getMic() : await openMic()
    } catch (err) {
      if (!(err instanceof MicMovedOn)) setError(err instanceof Error ? err.message : String(err))
      setPhase('idle')
      return
    }
    const stepSec = stepSeconds(latest.current.bpm)
    const [from, to] = opts.range
    const lead = prefs.countIn * STEPS_PER_BAR
    // Further into the song you hear what comes before instead of bare clicks.
    const rollIn = lead > 0 && from >= lead
    const engine = player.engine
    if (opts.lane) player.setReplacing({ lane: opts.lane, range: opts.range })
    engine.setMusicVolume(prefs.musicVolume)
    engine.setClickVolume(prefs.clickVolume)
    // Let the quiet stretch reach the engine before it starts.
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    const t0 = await engine.play({
      from: rollIn ? from - lead : from, countIn: rollIn ? 0 : prefs.countIn, metronome: prefs.click, loop: opts.loop ? opts.range : null
    })
    const plays = t0 + (rollIn ? lead * stepSec : 0)
    const sung = plays + engine.delay + (prefs.latency[latencyKey(prefs)] ?? reportedLatency(m.stream))
    const seconds = (to - from) * stepSec
    const s: Session = {
      ...opts, sung, seconds, stepSec, tape: new Tape(), writer: null, writerFrame: 0, id: '', pass: 0,
      until: opts.loop ? Infinity : sung + seconds, gaps: 0, clock: { wall: performance.now(), audio: nativeContext().currentTime },
      timer: 0, saving: Promise.resolve()
    }
    session.current = s
    m.setMelody(melodyOnClock(latest.current, opts, sung, m.sampleRate))
    startWriter(s)
    setPhase('countin')
    const beatSec = stepSec * 4
    s.timer = window.setInterval(() => {
      if (session.current !== s) return
      const audio = nativeContext().currentTime
      const wall = performance.now()
      // The audio clock stands still while the computer can't keep up.
      if ((wall - s.clock.wall) / 1000 - (audio - s.clock.audio) > 0.08) s.gaps++
      s.clock = { wall, audio }
      if (audio < plays) return setBeat(Math.max(1, prefs.countIn * 4 - Math.ceil((plays - audio) / beatSec) + 1))
      setPhase((p) => (p === 'countin' ? 'recording' : p))
      const heard = s.tape.end / m.sampleRate
      const passEnd = s.sung + (s.pass + 1) * s.seconds
      if (s.loop && heard >= passEnd + POST) {
        keepPass(s, passEnd)
        s.pass++
        startWriter(s)
      } else if (heard >= s.until + (s.until === s.sung + s.seconds ? POST : 0)) void finish(true)
    }, 40)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getMic, latest, openMic])

  /** Stop and keep what was sung. During the count-in it just stops. */
  const stop = useCallback(() => {
    const s = session.current
    if (!s) return
    const sung = nativeContext().currentTime
    if (sung < s.sung) return void finish(false)
    // Let the last moments arrive.
    s.until = Math.min(s.until, sung + 0.05)
    s.loop = false
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const cancel = useCallback(() => {
    void finish(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A recording that was cut off by a crash comes back as a take.
  const recovered = useRef(false)
  useEffect(() => {
    if (recovered.current) return
    recovered.current = true
    void (async () => {
      // If another window has this song, that is where it is being recorded.
      if (!(await hold())) return
      const found = await recoverDraft(latest.current.id)
      if (!found || !open.current) return
      const { draft, audio, done } = found
      const known = latest.current.lanes.some((l) => l.takes.some((t) => t.id === draft.id))
      if (known && (await getAudio(draft.id, 'raw'))) return void done()
      flash('Bringing back a recording that was cut off last time…')
      const kept = await args.current.vocals.keepRecording(audio, draft.start, { id: draft.id, lane: draft.lane, range: draft.range })
      if (kept.stored) letGo(draft.id, done)
      flash('A recording that was cut off last time has been saved as a take.')
    })().catch((err) => setError(`A recording that was cut off last time could not be brought back yet. ${err instanceof Error ? err.message : ''}`))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flash, hold, latest])

  return { phase, beat, takes, error, setError, micOn, openMic, closeMic, level, mic: getMic, start, stop, cancel, busy, whenIdle }
}

export type Recorder = ReturnType<typeof useRecorder>
