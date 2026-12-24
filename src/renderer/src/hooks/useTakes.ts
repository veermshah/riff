import { useCallback, useEffect, useRef, useState } from 'react'
import { audioIds, type Project } from '@shared/project'
import { peaksOf, toBuffer, type StoredAudio } from '../lib/audio'
import { getAudio, getExtra, putAudio, putExtra } from '../lib/audioStore'
import type { Engine } from '../lib/engine'

/** The sound of every take in the song: loaded from storage, handed to the engine, and drawn. */
export function useTakes(project: Project, engine: Engine | null) {
  const buffers = useRef(new Map<string, AudioBuffer>())
  /** What has been asked for: a drawing for every take, and the sound only of those you hear. */
  const asked = useRef(new Map<string, 'drawing' | 'sound'>())
  const loading = useRef(new Set<Promise<unknown>>())
  const [peaks, setPeaks] = useState<Record<string, Float32Array>>({})
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set())
  const engineRef = useRef(engine)
  engineRef.current = engine

  const show = useCallback((id: string, audio: StoredAudio) => {
    const buffer = toBuffer(audio)
    buffers.current.set(id, buffer)
    engineRef.current?.setAudio(id, buffer)
    const drawn = peaksOf(audio)
    setPeaks((p) => ({ ...p, [id]: drawn }))
    setMissing((m) => (m.has(id) ? new Set([...m].filter((x) => x !== id)) : m))
    return drawn
  }, [])

  /** New sound for a take: heard at once and stored. */
  const setTake = useCallback((id: string, audio: StoredAudio) => {
    asked.current.set(id, 'sound')
    void putExtra(id, 'peaks', show(id, audio))
    return putAudio(id, 'out', audio)
  }, [show])

  const load = useCallback(async (id: string, sound: boolean) => {
    const drawn = sound ? null : await getExtra<Float32Array>(id, 'peaks')
    if (drawn) return setPeaks((p) => ({ ...p, [id]: drawn }))
    const audio = (await getAudio(id, 'out')) ?? (await getAudio(id, 'raw'))
    if (!audio) setMissing((m) => new Set([...m, id]))
    else if (sound) show(id, audio)
    else {
      const fresh = peaksOf(audio)
      setPeaks((p) => ({ ...p, [id]: fresh }))
      void putExtra(id, 'peaks', fresh)
    }
  }, [show])

  const ids = audioIds(project).join(' ')
  const heard = [...new Set(project.lanes.flatMap((l) => l.clips.map((c) => c.take)))].sort().join(' ')
  useEffect(() => {
    const sounding = new Set(heard.split(' '))
    for (const id of ids ? ids.split(' ') : []) {
      const want = sounding.has(id) ? 'sound' : 'drawing'
      if (asked.current.get(id) === 'sound' || asked.current.get(id) === want) continue
      asked.current.set(id, want)
      const job = load(id, want === 'sound').finally(() => loading.current.delete(job))
      loading.current.add(job)
    }
  }, [ids, heard, load])

  /** Resolves once everything you hear is in memory and as it should be, for rendering it. */
  const ready = useCallback(async () => { while (loading.current.size) await Promise.all(loading.current) }, [])
  /** Work on the sound of takes that has to be done before they are ready. */
  const wait = useCallback((work: Promise<void>) => {
    const job = work.finally(() => loading.current.delete(job))
    loading.current.add(job)
  }, [])

  // A fresh engine starts with nothing.
  useEffect(() => {
    if (engine) for (const [id, buffer] of buffers.current) engine.setAudio(id, buffer)
  }, [engine])

  return { buffers: buffers.current as ReadonlyMap<string, AudioBuffer>, peaks, missing, setTake, ready, wait }
}

export type Takes = ReturnType<typeof useTakes>
