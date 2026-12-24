import { useCallback, useEffect, useRef, useState } from 'react'
import { DOWNLOAD_SIZE } from '@shared/vocals/kokoro'
import { Stopped, downloadVoices, removeVoices, voicesArrived, voicesReady } from '../lib/guideVoice'

/** Whether the guide voices are on this computer, and getting them here. */
export function useGuideVoices() {
  /** Null until we have looked. */
  const [ready, setReady] = useState<boolean | null>(null)
  /** Bytes that are here while it downloads; null when it doesn't. */
  const [bytes, setBytes] = useState<number | null>(null)
  /** Bytes left over from a download that was stopped. */
  const [part, setPart] = useState(0)
  const [problem, setProblem] = useState('')
  const stopper = useRef<AbortController | null>(null)

  const look = useCallback(async () => {
    setPart(Math.round((await voicesArrived()) * DOWNLOAD_SIZE))
    setReady(await voicesReady())
  }, [])
  useEffect(() => {
    void look()
    return () => stopper.current?.abort()
  }, [look])

  const download = useCallback(async (): Promise<boolean> => {
    const stop = (stopper.current = new AbortController())
    setProblem('')
    setBytes((b) => b ?? 0)
    try {
      await downloadVoices(setBytes, stop.signal)
      return true
    } catch (err) {
      if (!(err instanceof Stopped)) setProblem(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setBytes(null)
      await look()
    }
  }, [look])

  const stop = useCallback(() => stopper.current?.abort(), [])

  const remove = useCallback(async () => {
    await removeVoices()
    setProblem('')
    await look()
  }, [look])

  return { ready, bytes, part, problem, setProblem, download, stop, remove }
}

export type GuideVoices = ReturnType<typeof useGuideVoices>
