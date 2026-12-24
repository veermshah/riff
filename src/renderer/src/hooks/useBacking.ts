import { useCallback, useEffect, useRef, useState } from 'react'
import type { AiSource, AiTask } from '@shared/backing'
import { addVersion, bandLane, endRange, laneFor, LANE_NAME, nameOf, pieceWindow, settle } from '@shared/backingLanes'
import type { Addable, BackingJob, BackingProblem, BackingProgress } from '@shared/backingCalls'
import { DEFAULT_TUNE } from '@shared/song'
import { MAX_LANES, newTakeId, songSeconds, stepSeconds, type Project, type Take } from '@shared/project'
import { api } from '../lib/api'
import { audioSeconds, type StoredAudio } from '../lib/audio'
import { decodeMusic, fitMusic, laneAudio, songGuide, voiceOnly, wavFor } from '../lib/backing'
import type { Edit } from './useProject'
import type { Takes } from './useTakes'

interface Args {
  latest: React.RefObject<Project>
  edit: Edit
  takes: Takes
  flash: (msg: string) => void
}

export interface BackingAsk {
  task: AiTask
  where: BackingJob['where']
  prompt: string
  versions: number
  /** 0..1, for following the song. */
  follow?: number
  /** Steps, for making one part again. */
  range?: [number, number]
  instruments?: Addable[]
}

export interface BackingWork {
  task: AiTask
  version: number
  of: number
  stage: BackingProgress['stage'] | 'listening' | 'fitting'
  amount: number | null
  since: number
}

export interface BackingTrouble {
  problem: BackingProblem
  message: string
}

class Trouble extends Error {
  constructor(public problem: BackingProblem, message: string) {
    super(message)
  }
}

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const numbered = (label: string, names: string[]) => {
  for (let n = 1; ; n++) if (!names.includes(`${label} ${n}`)) return `${label} ${n}`
}

/** Asking for backing music and putting what comes back on the timeline. Lives with the song, so it carries on while you use other tabs. */
export function useBacking({ latest, edit, takes, flash }: Args) {
  const [work, setWork] = useState<BackingWork | null>(null)
  const [trouble, setTrouble] = useState<BackingTrouble | null>(null)
  const current = useRef(0)

  // Nothing can be left running for a song that is no longer open.
  useEffect(() => () => {
    current.current++
    void api.desktop?.call('backing:cancel')
  }, [])

  const cancel = useCallback(() => {
    current.current++
    setWork(null)
    void api.desktop?.call('backing:cancel')
    flash('Stopped. ACE-Step may still finish the version it was on before it starts another.')
  }, [flash])

  const make = useCallback(async (ask: BackingAsk) => {
    const desktop = api.desktop
    if (!desktop) return
    const mine = ++current.current
    const live = () => mine === current.current
    const update = (patch: Partial<BackingWork>) => { if (live()) setWork((w) => (w ? { ...w, ...patch } : w)) }
    const p = latest.current
    const id = `b${Date.now().toString(36)}`
    const part = ask.task === 'vocal' && ask.instruments?.length === 1 ? ask.instruments[0] : undefined
    const piece = ask.task === 'redo' || ask.task === 'extend'
    const lane = (!part && bandLane(p)) || laneFor(part ? `AI ${part}` : LANE_NAME)
    setTrouble(null)
    setWork({ task: ask.task, version: 1, of: ask.versions, stage: 'listening', amount: null, since: Date.now() })
    const off = desktop.on('backing:progress', (e) => { if (e.id.startsWith(id)) update({ stage: e.stage, amount: e.amount }) })
    let made = 0
    try {
      if (!p.lanes.some((l) => l.id === lane.id) && p.lanes.length >= MAX_LANES) throw new Trouble('failed', `A song can have ${MAX_LANES} audio tracks. Delete one to make room.`)
      const window = piece ? pieceWindow(p, lane, ask.task === 'extend' ? endRange(p, lane) : ask.range!) : null
      const guide = ask.task === 'follow' || ask.task === 'vocal' ? await songGuide(p) : null
      const sent = window ? await laneAudio(p, lane, takes.buffers, window.send) : ask.task === 'follow' ? guide : ask.task === 'vocal' ? await voiceOnly(p, takes.buffers) : null
      if (!sent && ask.task === 'follow') throw new Trouble('failed', 'There is nothing to follow yet. Write some music in Arrange first, or choose Something new.')
      if (!sent && ask.task === 'vocal') throw new Trouble('failed', 'There is no singing to play around yet. Record your vocal first.')
      const song = songSeconds(p)
      const wav = sent && wavFor(sent)

      for (let i = 0; i < ask.versions && live(); i++) {
        update({ version: i + 1, stage: 'sending', amount: null })
        const res = await desktop.call('backing:make', {
          id: `${id}-${i}`, where: ask.where, task: ask.task, prompt: ask.prompt, bpm: p.bpm, key: p.key,
          seconds: window ? Math.max(10, window.range[1]) : sent ? Math.max(10, audioSeconds(sent)) : Math.max(10, song + 2),
          ...(ask.follow !== undefined ? { follow: ask.follow } : {}), ...(window ? { range: window.range } : {}), ...(ask.instruments ? { instruments: ask.instruments } : {}),
          seed: Math.floor(Math.random() * 2 ** 31)
        }, wav)
        if (!live()) return
        if (!res.ok) throw new Trouble(res.problem, res.message)
        update({ stage: 'fitting', amount: null })
        const music = await decodeMusic(res.audio)
        let audio: StoredAudio
        let start = 0
        let timing: AiSource['timing']
        if (window) {
          const stepSec = stepSeconds(p.bpm)
          audio = cut(music, window.range)
          start = window.send[0] + window.range[0] / stepSec
        } else {
          const fit = await fitMusic({ audio: music.channels, sampleRate: music.sampleRate, guide: guide?.channels ?? null, guideRate: guide?.sampleRate ?? 0, along: !!sent, bpm: p.bpm, seconds: song })
          audio = { sampleRate: music.sampleRate, channels: fit.channels }
          // Something played around a voice needn't share a beat with Riff's band, so not finding one is no news.
          timing = ask.task === 'vocal' && fit.verdict === 'unsure' ? undefined : fit.verdict
        }
        if (!live()) return
        const now = latest.current
        const laneNow = now.lanes.find((l) => l.id === lane.id)
        const label = window ? nameOf(p, window.make) : 'Version'
        const take: Take = {
          id: newTakeId(), name: numbered(label, laneNow?.takes.map((t) => t.name) ?? []), kind: 'imported', start, duration: audioSeconds(audio), tune: { ...DEFAULT_TUNE, on: false },
          source: {
            engine: res.engine, model: res.model, prompt: ask.prompt, task: ask.task, date: today(), bpm: p.bpm,
            ...(ask.where === 'huggingface' ? { host: 'Hugging Face' } : {}), ...(part ? { part } : {}), ...(timing ? { timing } : {})
          }
        }
        await takes.setTake(take.id, audio)
        if (!live()) return
        const hear = made === 0
        edit((cur) => addVersion(cur, settle(take, p, cur), { lane, hear }))
        made++
      }
      if (live()) {
        flash(made > 1 ? `${made} versions are ready. Press play and switch between them.` : 'Your backing music is ready.')
      }
    } catch (err) {
      if (!live()) return
      const t = err instanceof Trouble ? err : null
      if (!t) console.error(err)
      if (t?.problem !== 'cancelled') setTrouble({ problem: t?.problem ?? 'failed', message: t?.message ?? (err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.') })
    } finally {
      off()
      if (live()) setWork(null)
    }
  }, [edit, flash, latest, takes])

  return { work, trouble, clearTrouble: useCallback(() => setTrouble(null), []), make, cancel }
}

const cut = (a: StoredAudio, [from, to]: [number, number]): StoredAudio => ({
  sampleRate: a.sampleRate,
  channels: a.channels.map((c) => c.slice(Math.round(from * a.sampleRate), Math.round(to * a.sampleRate)))
})

export type Backing = ReturnType<typeof useBacking>
