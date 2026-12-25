import { useCallback, useEffect, useMemo, useState } from 'react'
import { aiUse } from '@shared/backing'
import type { Project } from '@shared/project'
import { audioFacts, readiness, type AudioFacts, type CoverFacts, type ReadyItem } from '@shared/readiness'
import { NO_PEOPLE, today, type People, type ReleaseInfo } from '@shared/release'
import type { Control } from '../lib/audioJobs'
import { renderMaster, type Master } from '../lib/master'
import { covers, loadPeople, savePeople, type SavedCover } from '../lib/releaseStore'
import { useStudio } from './studio'

/** Everything that changes how the finished song sounds. */
const soundOf = (p: Project) => JSON.stringify([p.id, p.bpm, p.swing, p.sections, p.slots, p.parts, p.lanes, p.bandMuted, p.master])

/** The last song that was rendered here. One is enough, and they are large. */
let heard: { sound: string; master: Master; facts: AudioFacts } | null = null

export interface Release {
  info: ReleaseInfo
  set: (patch: Partial<ReleaseInfo>) => void
  people: People
  setPeople: (p: People) => void
  cover: SavedCover | null
  setCover: (c: SavedCover | null) => Promise<boolean>
  /** Null when the song has changed since Riff last listened to it. */
  facts: AudioFacts | null
  /** The finished sound of the song as it is now, rendered only when it has to be. */
  master: (ctl: Control) => Promise<Master>
  items: ReadyItem[]
  now: string
}

/** What a release needs, collected from the song and from this computer. */
export function useRelease(): Release {
  const { project, latest, edit, takes } = useStudio()
  const { id } = project
  const [people, setNames] = useState<People>(NO_PEOPLE)
  const [cover, setSaved] = useState<SavedCover | null>(null)
  const [, listened] = useState(0)

  useEffect(() => {
    let current = true
    void loadPeople(id).then((p) => current && setNames(p))
    void covers.get(id).then((c) => current && setSaved(c))
    return () => { current = false }
  }, [id])

  const set = useCallback((patch: Partial<ReleaseInfo>) => edit((p) => ({ ...p, release: { ...p.release, ...patch } }), false), [edit])
  const setPeople = useCallback((p: People) => {
    setNames(p)
    void savePeople(id, p)
  }, [id])
  const setCover = useCallback((c: SavedCover | null) => {
    setSaved(c)
    return c ? covers.put(id, c) : covers.delete(id)
  }, [id])

  const master = async (ctl: Control) => {
    const song = latest.current
    const sound = soundOf(song)
    if (heard?.sound !== sound) {
      heard = null
      const made = await renderMaster(song, takes.buffers, ctl)
      heard = { sound, master: made, facts: audioFacts(made.audio.channels, made.audio.sampleRate, made.loudness) }
      listened((n) => n + 1)
    }
    return heard!.master
  }

  const { sections, slots, parts, lanes, bpm, swing, bandMuted, master: level } = project
  const sound = useMemo(() => soundOf(project), [id, sections, slots, parts, lanes, bpm, swing, bandMuted, level]) // eslint-disable-line react-hooks/exhaustive-deps
  const facts = heard?.sound === sound ? heard.facts : null

  const now = today()
  const coverFacts: CoverFacts | null = cover && { width: 3000, height: 3000, bytes: cover.file.size, type: cover.file.type, title: cover.title, artist: cover.artist }
  const items = readiness({ project, people, audio: facts, cover: coverFacts, ai: aiUse(project), missing: takes.missing, now })
  return { info: project.release, set, people, setPeople, cover, setCover, facts, master, items, now }
}
