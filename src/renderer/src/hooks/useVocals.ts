import { useCallback, useRef, useState } from 'react'
import { DEFAULT_TUNE, type VoiceId } from '@shared/song'
import { hearTake, newLane, newTakeId, stepSeconds, totalSteps, type Lane, type Project, type Take } from '@shared/project'
import { isMelodyPart } from '@shared/vocals/tune'
import { singPlan } from '@shared/singPlan'
import { guideLines } from '@shared/vocals/guide'
import { putAudio } from '../lib/audioStore'
import { audioSeconds, type StoredAudio } from '../lib/audio'
import { Stopped, singLines, voiceName } from '../lib/guideVoice'
import type { Edit } from './useProject'
import type { Takes } from './useTakes'
import { useGuideVoices } from './useGuideVoices'
import { useTuning } from './useTuning'

interface Args {
  project: Project
  latest: React.RefObject<Project>
  edit: Edit
  takes: Takes
  flash: (msg: string) => void
}

const laneOf = (p: Project, takeId: string) => p.lanes.find((l) => l.takes.some((t) => t.id === takeId))

const mapLane = (p: Project, laneId: string, fn: (l: Lane) => Lane): Project => ({ ...p, lanes: p.lanes.map((l) => (l.id === laneId ? fn(l) : l)) })

const nextTakeName = (lane?: Lane) => `Take ${1 + Math.max(0, ...(lane?.takes ?? []).map((t) => +(/^Take (\d+)$/.exec(t.name)?.[1] ?? 0)))}`

/** Everything that turns singing into takes on the timeline: recording, tuning and generated voices. */
export function useVocals({ project, latest, edit, takes, flash }: Args) {
  /** What is being worked on ('' when idle), and for which take. */
  const [singing, setWork] = useState<{ text: string; take?: string }>({ text: '' })
  const tuning = useTuning({ project, latest, edit, takes, flash })
  const work = singing.text ? singing : tuning.work

  /** Put a take on a lane and make it the one you hear over a range. The synth guide melody makes way for the voice. */
  const addTake = useCallback((take: Take, opts: { lane?: string; range?: [number, number]; newLaneName?: string } = {}): string => {
    let mutedGuide = false
    const fresh = newLane(opts.newLaneName ?? 'Vocal', 'vocal')
    const laneId = latest.current.lanes.some((l) => l.id === opts.lane) ? opts.lane! : fresh.id
    edit((p) => {
      const stepSec = stepSeconds(p.bpm)
      const lane = p.lanes.find((l) => l.id === laneId) ?? fresh
      const [from, to] = opts.range ?? [take.start, take.start + take.duration / stepSec]
      const filled = hearTake({ ...lane, takes: [...lane.takes, take] }, take.id, from, to, stepSec)
      const guide = p.parts.find((x) => isMelodyPart(x) && !x.muted)
      mutedGuide = !!guide
      return {
        ...p,
        parts: p.parts.map((x) => (x === guide ? { ...x, muted: true } : x)),
        lanes: p.lanes.includes(lane) ? p.lanes.map((l) => (l === lane ? filled : l)) : [...p.lanes, filled]
      }
    })
    if (mutedGuide) flash('Muted the synth Vocal guide so you hear the voice. Unmute it in Arrange any time.')
    return laneId
  }, [edit, flash, latest])

  const updateTake = useCallback((id: string, patch: Partial<Take>, record = true) => {
    edit((p) => {
      const lane = laneOf(p, id)
      return lane ? mapLane(p, lane.id, (l) => ({ ...l, takes: l.takes.map((t) => (t.id === id ? { ...t, ...patch } : t)) })) : p
    }, record)
  }, [edit])

  const lastTune = useRef({ id: '', at: 0 })
  /** Change how a take is tuned; its sound follows by itself. One drag of a slider is one step to undo. */
  const retune = useCallback((id: string, patch: Pick<Partial<Take>, 'tune' | 'edits'>, settled = false) => {
    const { id: before, at } = lastTune.current
    const now = performance.now()
    updateTake(id, patch, settled || before !== id || now - at > 800)
    lastTune.current = settled ? { id: '', at: 0 } : { id, at: now }
  }, [updateTake])

  /** Keep a recording: store the original, tune it, and put it on the timeline. */
  const keepRecording = useCallback(async (raw: StoredAudio, start: number, opts: { id?: string; lane?: string; range?: [number, number] } = {}) => {
    const p = latest.current
    const lane = p.lanes.find((l) => l.id === opts.lane)
    const take: Take = {
      id: opts.id ?? newTakeId(), name: nextTakeName(lane), kind: 'recorded', start, duration: audioSeconds(raw),
      tune: lane?.takes.at(-1)?.tune ?? DEFAULT_TUNE
    }
    // The original is safe on disk before anything is done to it.
    const stored = await putAudio(take.id, 'raw', raw)
    const tuned = await tuning.process(take, raw)
    await takes.setTake(take.id, tuned.audio)
    await tuned.keep()
    return { take, lane: addTake(take, opts), stored }
  }, [addTake, latest, takes, tuning.process])

  const voices = useGuideVoices()
  const { setProblem } = voices
  const stopper = useRef<AbortController | null>(null)

  /** Sing the lyrics on the melody, into a new take or in place of an old one. */
  const sing = useCallback(async (voice: VoiceId, synthetic: boolean, existing?: Take): Promise<boolean> => {
    const p = latest.current
    const lines = guideLines(p)
    if (!lines.length) {
      flash(p.lyrics.trim() ? 'There is no melody to sing yet. Write one on the Vocal track first.' : 'There are no lyrics to sing yet.')
      return false
    }
    stopper.current?.abort()
    const { signal } = (stopper.current = new AbortController())
    setWork({ text: 'Getting ready to sing…', take: existing?.id })
    try {
      const { audio, from } = await singLines(lines, voice, {
        synthetic, signal,
        onProgress: (done, all, left) => {
          if (signal.aborted) return
          const time = left === null || left < 4 ? '' : `, about ${left < 90 ? `${Math.ceil(left / 5) * 5} seconds` : `${Math.round(left / 60)} minutes`} left`
          setWork({ text: `Singing line ${done + 1} of ${all}${time}…`, take: existing?.id })
        }
      })
      if (signal.aborted) return false
      // New sound is always a new take: undo brings back the old one with the sound it had.
      const id = newTakeId()
      await takes.setTake(id, audio)
      const name = synthetic ? `${voiceName(voice)} (synthetic)` : `${voiceName(voice)} sings`
      const take: Take = {
        id, name, kind: 'generated', start: from / stepSeconds(p.bpm), duration: audioSeconds(audio), voice, tune: { ...DEFAULT_TUNE, on: false }, ...(synthetic ? {} : { singer: 'kokoro' as const })
      }
      if (existing) edit((cur) => {
        const lane = laneOf(cur, existing.id)
        if (!lane) return cur
        const swapped = { ...lane, takes: lane.takes.map((t) => (t.id === existing.id ? take : t)), clips: lane.clips.filter((c) => c.take !== existing.id) }
        return mapLane(cur, lane.id, () => hearTake(swapped, id, 0, totalSteps(cur) + 32, stepSeconds(cur.bpm)))
      })
      else addTake(take, { newLaneName: name })
      const silent = singPlan(p).length - lines.length
      if (silent > 0) flash(`${silent} ${silent === 1 ? 'line has' : 'lines have'} no melody yet, so ${silent === 1 ? 'it is' : 'they are'} not sung.`)
      return true
    } catch (err) {
      if (signal.aborted || err instanceof Stopped) return false
      console.error(err)
      const sorry = 'The voice could not sing on this computer. Close other apps to free up memory, then try again.'
      if (synthetic) flash(sorry)
      else setProblem(sorry)
      return false
    } finally {
      if (stopper.current?.signal === signal) setWork({ text: '' })
    }
  }, [addTake, edit, flash, latest, setProblem, takes])

  const generate = useCallback((voice: VoiceId, synthetic = false) => sing(voice, synthetic), [sing])

  /** The same take again: on the melody and words as they are now, or in another voice. */
  const revoice = useCallback(async (take: Take, voice: VoiceId) => {
    if (voices.ready) return void sing(voice, false, take)
    if (take.singer) return flash('Download the voices first, at the bottom of this screen.')
    void sing(voice, true, take)
  }, [flash, sing, voices.ready])

  const cancel = useCallback(() => {
    stopper.current?.abort()
    setWork({ text: '' })
  }, [])

  return { work, addTake, updateTake, retune, keepRecording, generate, revoice, cancel, voices }
}

export type Vocals = ReturnType<typeof useVocals>
