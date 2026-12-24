import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import type { AiSource, AiTask } from '@shared/backing'
import { addVersion, bandLane, ENDING, endRange, laneFor, LANE_NAME, nameOf, pieceWindow, settle } from '@shared/backingLanes'
import type { Addable, BackingJob, BackingProblem, BackingProgress } from '@shared/backingCalls'
import { DEFAULT_TUNE } from '@shared/song'
import { MAX_LANES, newTakeId, songSeconds, stepSeconds, type Lane, type Project, type Take } from '@shared/project'
import { api } from '../lib/api'
import { audioSeconds, type StoredAudio } from '../lib/audio'
import { putAudio } from '../lib/audioStore'
import { decodeMusic, fitMusic, laneAudio, songGuide, voiceOnly, wavFor } from '../lib/backing'
import { loadSong, saveSong } from '../lib/library'
import type { Edit } from './useProject'
import type { Takes } from './useTakes'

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
  /** The song it is for, which needn't be the one that is open. */
  song: string
  title: string
  version: number
  of: number
  stage: BackingProgress['stage'] | 'listening' | 'fitting' | 'holding'
  amount: number | null
  since: number
}

export interface BackingTrouble {
  song: string
  problem: BackingProblem
  message: string
}

class Trouble extends Error {
  constructor(public problem: BackingProblem, message: string) {
    super(message)
  }
}

// ---------------------------------------------------------------------------
// The work itself outlives the screen: open another song in the meantime and
// the music still lands in the song it was made for.
// ---------------------------------------------------------------------------

interface Screen {
  edit: Edit
  whenIdle: () => Promise<void>
  flash: (msg: string) => void
}

interface State {
  work: BackingWork | null
  trouble: BackingTrouble | null
}

const screens = new Map<string, Screen>()
let state: State = { work: null, trouble: null }
let current = 0
const watchers = new Set<() => void>()
const watch = (cb: () => void) => {
  watchers.add(cb)
  return () => { watchers.delete(cb) }
}
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch }
  for (const w of watchers) w()
}

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const numbered = (label: string, names: string[]) => {
  for (let n = 1; ; n++) if (!names.includes(`${label} ${n}`)) return `${label} ${n}`
}

/** Put a finished version into its song, open or not. */
async function land(given: Project, change: (p: Project) => Project, holding: () => void) {
  for (;;) {
    const screen = screens.get(given.id)
    if (!screen) {
      const r = await loadSong(given.id)
      if (r) await saveSong({ ...r, project: change(r.project), updatedAt: Date.now() }, false)
      return
    }
    // New music under a take that is being sung would ruin it.
    holding()
    await screen.whenIdle()
    if (screens.get(given.id) !== screen) continue
    screen.edit(change)
    return
  }
}

async function run(ask: BackingAsk, p: Project, takes: Takes) {
  const desktop = api.desktop
  if (!desktop) return
  const mine = ++current
  const live = () => mine === current
  const update = (patch: Partial<BackingWork>) => { if (live() && state.work) set({ work: { ...state.work, ...patch } }) }
  const id = `b${Date.now().toString(36)}`
  const part = ask.task === 'vocal' && ask.instruments?.length === 1 ? ask.instruments[0] : undefined
  const lane: Lane = (!part && bandLane(p)) || laneFor(part ? `AI ${part}` : LANE_NAME)
  set({ trouble: null, work: { song: p.id, title: p.title, version: 1, of: ask.versions, stage: 'listening', amount: null, since: Date.now() } })
  const off = desktop.on('backing:progress', (e) => { if (e.id.startsWith(id)) update({ stage: e.stage, amount: e.amount }) })
  const say = (msg: string) => screens.get(p.id)?.flash(msg)
  let made = 0
  try {
    if (!p.lanes.some((l) => l.id === lane.id) && p.lanes.length >= MAX_LANES) throw new Trouble('failed', `A song can have ${MAX_LANES} audio tracks. Delete one to make room.`)
    await takes.ready()
    const piece = ask.task === 'redo' || ask.task === 'extend'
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
        seconds: Math.max(10, window ? window.range[1] : sent ? audioSeconds(sent) : song + 2),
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
        audio = cut(music, window.range)
        start = window.send[0] + window.range[0] / stepSeconds(p.bpm)
      } else {
        const fit = await fitMusic({ audio: music.channels, sampleRate: music.sampleRate, guide: guide?.channels ?? null, guideRate: guide?.sampleRate ?? 0, along: !!sent, bpm: p.bpm, seconds: song })
        audio = { sampleRate: music.sampleRate, channels: fit.channels }
        // Something played around a voice needn't share a beat with Riff's band, so not finding one is no news.
        timing = ask.task === 'vocal' && fit.verdict === 'unsure' ? undefined : fit.verdict
      }
      if (!live()) return
      const label = !window ? 'Version' : ask.task === 'extend' ? ENDING : nameOf(p, window.make)
      const take: Take = {
        id: newTakeId(), name: label, kind: 'imported', start, duration: audioSeconds(audio), tune: { ...DEFAULT_TUNE, on: false },
        source: {
          engine: res.engine, model: res.model, prompt: ask.prompt, task: ask.task, date: today(), bpm: p.bpm,
          ...(ask.where === 'huggingface' ? { host: 'Hugging Face' } : {}), ...(part ? { part } : {}), ...(timing ? { timing } : {})
        }
      }
      // Only what is heard gets loaded again from there, so several long versions don't fill the memory.
      await putAudio(take.id, 'raw', audio)
      const hear = made === 0
      await land(p, (now) => {
        const names = now.lanes.find((l) => l.id === lane.id)?.takes.map((t) => t.name) ?? []
        return addVersion(now, { ...settle(take, p, now), name: numbered(label, names) }, { lane: { ...lane, takes: [], clips: [] }, hear })
      }, () => update({ stage: 'holding', amount: null }))
      made++
    }
    if (live()) say(made > 1 ? `${made} versions are ready. Press play and switch between them.` : 'Your backing music is ready.')
  } catch (err) {
    if (!live()) return
    const t = err instanceof Trouble ? err : null
    if (!t) console.error(err)
    const message = t?.message ?? (err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.')
    if (t?.problem !== 'cancelled') set({ trouble: { song: p.id, problem: t?.problem ?? 'failed', message } })
  } finally {
    off()
    if (live()) set({ work: null })
  }
}

const cut = (a: StoredAudio, [from, to]: [number, number]): StoredAudio => ({
  sampleRate: a.sampleRate,
  channels: a.channels.map((c) => c.slice(Math.round(from * a.sampleRate), Math.round(to * a.sampleRate)))
})

function cancel() {
  const song = state.work?.song
  current++
  set({ work: null })
  void api.desktop?.call('backing:cancel')
  if (song) screens.get(song)?.flash('Stopped. ACE-Step may still finish the version it was on before it starts another.')
}

interface Args {
  latest: React.RefObject<Project>
  edit: Edit
  takes: Takes
  /** Resolves once nothing is being recorded. */
  whenIdle: () => Promise<void>
  flash: (msg: string) => void
}

/** Asking for backing music and putting what comes back on the timeline. */
export function useBacking({ latest, edit, takes, whenIdle, flash }: Args) {
  const { work, trouble } = useSyncExternalStore(watch, () => state)
  const now = useRef({ takes, whenIdle, flash })
  now.current = { takes, whenIdle, flash }

  useEffect(() => {
    const { id } = latest.current
    const screen: Screen = { edit, whenIdle: () => now.current.whenIdle(), flash: (m) => now.current.flash(m) }
    screens.set(id, screen)
    return () => { if (screens.get(id) === screen) screens.delete(id) }
  }, [edit, latest])

  const make = useCallback((ask: BackingAsk) => run(ask, latest.current, now.current.takes), [latest])
  const clearTrouble = useCallback(() => set({ trouble: null }), [])
  return { work, trouble: trouble?.song === latest.current.id ? trouble : null, clearTrouble, make, cancel }
}

export type Backing = ReturnType<typeof useBacking>
