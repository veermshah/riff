import { useCallback, useEffect, useRef, useState } from 'react'
import { audioIds, type Project } from '@shared/project'
import { peaksOf, toBuffer, type StoredAudio } from '../lib/audio'
import { getAudio, putAudio } from '../lib/audioStore'
import type { Engine } from '../lib/engine'

/** The sound of every take in the song: loaded from storage, handed to the engine, and drawn. */
export function useTakes(project: Project, engine: Engine | null) {
  const buffers = useRef(new Map<string, AudioBuffer>())
  const asked = useRef(new Set<string>())
  const [peaks, setPeaks] = useState<Record<string, Float32Array>>({})
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set())
  const engineRef = useRef(engine)
  engineRef.current = engine

  const show = useCallback((id: string, audio: StoredAudio) => {
    const buffer = toBuffer(audio)
    buffers.current.set(id, buffer)
    engineRef.current?.setAudio(id, buffer)
    setPeaks((p) => ({ ...p, [id]: peaksOf(audio) }))
    setMissing((m) => (m.has(id) ? new Set([...m].filter((x) => x !== id)) : m))
  }, [])

  /** New sound for a take: heard at once and stored. */
  const setTake = useCallback((id: string, audio: StoredAudio) => {
    asked.current.add(id)
    show(id, audio)
    return putAudio(id, 'out', audio)
  }, [show])

  const ids = audioIds(project).join(' ')
  useEffect(() => {
    for (const id of ids ? ids.split(' ') : []) {
      if (asked.current.has(id)) continue
      asked.current.add(id)
      void (async () => {
        const audio = (await getAudio(id, 'out')) ?? (await getAudio(id, 'raw'))
        if (audio) show(id, audio)
        else setMissing((m) => new Set([...m, id]))
      })()
    }
  }, [ids, show])

  // A fresh engine starts with nothing.
  useEffect(() => {
    if (engine) for (const [id, buffer] of buffers.current) engine.setAudio(id, buffer)
  }, [engine])

  return { buffers: buffers.current as ReadonlyMap<string, AudioBuffer>, peaks, missing, setTake }
}

export type Takes = ReturnType<typeof useTakes>
