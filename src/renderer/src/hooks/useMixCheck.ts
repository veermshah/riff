import { useCallback, useEffect, useState } from 'react'
import type { MasterReport } from '@shared/master'
import type { Project } from '@shared/project'
import { renderMaster } from '../lib/master'
import { useStudio } from './studio'

export interface Check {
  /** The song as it was measured. */
  song: Project
  report: MasterReport
}

/** The last check of the open song, so changing tabs doesn't lose it. */
let kept: Check | null = null

const HEARD = ['bpm', 'swing', 'sections', 'slots', 'parts', 'lanes', 'bandMuted', 'master'] as const

/** The last check, if it still holds for this song. */
export const keptCheck = (song: Project) => (kept?.song.id === song.id && HEARD.every((k) => kept!.song[k] === song[k]) ? kept : null)
/** Feedback measures the same things, so what it finds counts as a check. */
export const keepCheck = (c: Check) => {
  kept = c
  listeners.forEach((l) => l(c))
}
const listeners = new Set<(c: Check) => void>()

/** Measure the whole song and what mastering does to it. */
export function useMixCheck() {
  const { project, latest, takes, work } = useStudio()
  const [check, setCheck] = useState<Check | null>(kept?.song.id === project.id ? kept : null)
  useEffect(() => {
    const take = (c: Check) => { if (c.song.id === project.id) setCheck(c) }
    listeners.add(take)
    return () => { listeners.delete(take) }
  }, [project.id])
  const stale = !!check && HEARD.some((k) => check.song[k] !== project[k])

  /** Run it; resolves to the result, or null when it was cancelled or failed. */
  const run = useCallback(async (): Promise<Check | null> => {
    let done: Check | null = null
    await work('Listening to the whole song…', async (control) => {
      const song = latest.current
      const { report } = await renderMaster(song, takes.buffers, control)
      if (!report) return
      done = kept = { song, report }
      setCheck(done)
    }, true)
    return done
  }, [latest, takes.buffers, work])

  return { check, stale, run }
}

export type MixCheck = ReturnType<typeof useMixCheck>
