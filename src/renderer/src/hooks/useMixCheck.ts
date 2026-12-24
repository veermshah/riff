import { useCallback, useState } from 'react'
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

/** Measure the whole song and what mastering does to it. */
export function useMixCheck() {
  const { project, latest, takes, work } = useStudio()
  const [check, setCheck] = useState<Check | null>(kept?.song.id === project.id ? kept : null)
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
