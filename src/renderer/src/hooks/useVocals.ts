import { useCallback, useRef, useState } from 'react'
import * as Tone from 'tone'
import { DEFAULT_TUNE, type TuneSettings, type VoiceId } from '@shared/song'
import { flatten, hearTake, newLane, newTakeId, stepSeconds, totalSteps, type Lane, type Project, type Take } from '@shared/project'
import { isMelodyPart, tuneContext, vocalMelody } from '@shared/vocals/tune'
import { VOICE_PRESETS } from '@shared/vocals/sing'
import { buildScore, guessAlignment, leadInStart, type Syllable } from '@shared/vocals/score'
import { songFacts } from '@shared/songwriter'
import { api } from '../lib/api'
import { getAudio, getExtra, putAudio, putExtra } from '../lib/audioStore'
import { audioSeconds, type StoredAudio } from '../lib/audio'
import { autotuneTake, singScore } from '../lib/vocals'
import type { Edit } from './useProject'
import type { Takes } from './useTakes'

interface Args {
  latest: React.RefObject<Project>
  edit: Edit
  takes: Takes
  canAskAi: boolean
  flash: (msg: string) => void
}

export const voiceName = (v: VoiceId) => VOICE_PRESETS[v].label.split(' (')[0]

const laneOf = (p: Project, takeId: string) => p.lanes.find((l) => l.takes.some((t) => t.id === takeId))

const mapLane = (p: Project, laneId: string, fn: (l: Lane) => Lane): Project => ({ ...p, lanes: p.lanes.map((l) => (l.id === laneId ? fn(l) : l)) })

const nextTakeName = (lane?: Lane) => `Take ${1 + Math.max(0, ...(lane?.takes ?? []).map((t) => +(/^Take (\d+)$/.exec(t.name)?.[1] ?? 0)))}`

/** Everything that turns singing into takes on the timeline: recording, tuning and generated voices. */
export function useVocals({ latest, edit, takes, canAskAi, flash }: Args) {
  /** What is being worked on ('' when idle), and for which take. */
  const [work, setWork] = useState<{ text: string; take?: string }>({ text: '' })
  const job = useRef(0)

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

  const process = useCallback(async (take: Take, raw: StoredAudio, clips: Lane['clips']): Promise<StoredAudio> => {
    if (take.kind !== 'recorded' || !take.tune.on) return raw
    const ctx = tuneContext(latest.current, take, clips, raw.sampleRate)
    return { sampleRate: raw.sampleRate, channels: [await autotuneTake(raw.channels[0], ctx, take.tune)] }
  }, [latest])

  const updateTake = useCallback((id: string, patch: Partial<Take>, record = true) => {
    edit((p) => {
      const lane = laneOf(p, id)
      return lane ? mapLane(p, lane.id, (l) => ({ ...l, takes: l.takes.map((t) => (t.id === id ? { ...t, ...patch } : t)) })) : p
    }, record)
  }, [edit])

  const timers = useRef<Record<string, number>>({})
  /** Change how a take is tuned. The work waits for the sliders to settle and always starts from the original recording. */
  const retune = useCallback((id: string, tune: TuneSettings) => {
    updateTake(id, { tune })
    window.clearTimeout(timers.current[id])
    timers.current[id] = window.setTimeout(async () => {
      const lane = laneOf(latest.current, id)
      const take = lane?.takes.find((t) => t.id === id)
      const raw = await getAudio(id, 'raw')
      if (!lane || !take) return
      if (!raw) return flash('The original recording is not on this computer, so it cannot be retuned.')
      setWork({ text: 'Tuning…', take: id })
      try {
        await takes.setTake(id, await process(take, raw, lane.clips))
      } catch (err) {
        flash(err instanceof Error ? err.message : String(err))
      } finally {
        setWork({ text: '' })
      }
    }, 350)
  }, [flash, latest, process, takes, updateTake])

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
    await takes.setTake(take.id, await process(take, raw, []))
    return { take, lane: addTake(take, opts), stored }
  }, [addTake, latest, process, takes])

  /** Sing syllables on the current Vocal melody, into a new take or over an old one. */
  const singTake = useCallback(async (voice: VoiceId, syllables: Syllable[], existing?: Take) => {
    const p = latest.current
    const melody = vocalMelody(flatten(p))
    const from = leadInStart(melody)
    const notes = buildScore(melody, syllables, p.bpm, from)
    if (!notes.length) throw new Error('There was nothing to sing. Check the lyrics and the Vocal track.')
    const sampleRate = Tone.getContext().sampleRate
    const audio: StoredAudio = { sampleRate, channels: [await singScore(notes, sampleRate, voice)] }
    const id = existing?.id ?? newTakeId()
    void putExtra(id, 'score', syllables)
    await takes.setTake(id, audio)
    const take: Take = {
      ...(existing ?? { tune: { ...DEFAULT_TUNE, on: false } }),
      id, name: existing?.name ?? `${voiceName(voice)} sings`, kind: 'generated', start: from, duration: audioSeconds(audio), places: undefined, voice
    }
    if (!existing) return void addTake(take, { newLaneName: `${voiceName(voice)} sings` })
    edit((cur) => {
      const lane = laneOf(cur, id)
      return lane ? mapLane(cur, lane.id, (l) => hearTake({ ...l, takes: l.takes.map((t) => (t.id === id ? take : t)) }, id, 0, totalSteps(cur) + 32, stepSeconds(cur.bpm))) : cur
    })
  }, [addTake, edit, latest, takes])

  const generate = useCallback(async (voice: VoiceId): Promise<boolean> => {
    const p = latest.current
    const melody = vocalMelody(flatten(p))
    if (!melody.length || !p.lyrics.trim()) return false
    const mine = ++job.current
    setWork({ text: 'Fitting your lyrics to the melody…' })
    let syllables: Syllable[]
    let note = ''
    if (canAskAi) {
      const res = await api.ai('alignLyrics', { lyrics: p.lyrics, melody, song: songFacts(p) })
      if (mine !== job.current) return false
      if (res.ok) {
        syllables = res.syllables
        note = res.message
      } else {
        if (res.error === 'Cancelled.') { setWork({ text: '' }); return false }
        syllables = guessAlignment(p.lyrics, melody)
        note = `I couldn't fit the words (${res.error}), so this is a rough guess at them.`
      }
    } else {
      syllables = guessAlignment(p.lyrics, melody)
      note = 'Sung with a rough guess at the words. Connect an AI in Settings to fit them properly.'
    }
    setWork({ text: 'Singing…' })
    try {
      await singTake(voice, syllables)
      if (note) flash(note)
      return true
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      if (mine === job.current) setWork({ text: '' })
    }
  }, [canAskAi, flash, latest, singTake])

  const revoice = useCallback(async (take: Take, voice: VoiceId) => {
    const p = latest.current
    const syllables = (await getExtra<Syllable[]>(take.id, 'score')) ?? guessAlignment(p.lyrics, vocalMelody(flatten(p)))
    setWork({ text: 'Singing…', take: take.id })
    try {
      await singTake(voice, syllables, take)
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err))
    } finally {
      setWork({ text: '' })
    }
  }, [flash, latest, singTake])

  const cancel = useCallback(() => {
    job.current++
    void api.cancelAi('alignLyrics')
    setWork({ text: '' })
  }, [])

  return { work, addTake, updateTake, retune, keepRecording, generate, revoice, cancel }
}

export type Vocals = ReturnType<typeof useVocals>
