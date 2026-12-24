import { useCallback, useEffect, useRef, useState } from 'react'
import { creditAi } from '@shared/backing'
import type { AiProgress, Settings } from '@shared/ipc'
import type { ComposeSongRequest } from '@shared/songwriter'
import type { Project } from '@shared/project'
import { api } from '../lib/api'
import type { Edit, Turn } from './useProject'

export const progressText = (p: AiProgress | null, fallback = 'Writing') =>
  `${p?.stage ?? fallback}${p?.chars ? `, ${(p.chars / 1000).toFixed(1)}k characters` : '…'}`

/** The progress of one AI job, or null when it isn't running. */
export function useAiProgress(job: AiProgress['job'], running: boolean): AiProgress | null {
  const [progress, setProgress] = useState<AiProgress | null>(null)
  useEffect(() => {
    if (!running) return
    setProgress(null)
    return api.onAiProgress((p) => { if (p.job === job) setProgress(p) })
  }, [job, running])
  return running ? progress : null
}

interface Args {
  latest: React.RefObject<Project>
  edit: Edit
  turns: Turn[]
  setTurns: React.Dispatch<React.SetStateAction<Turn[]>>
  settings: Settings
  /** Called instead of composing when there is no way to reach an AI yet. */
  onNeedSetup: (retry: () => void) => void
  onDone: (project: Project) => void
}

export type SongAsk = Pick<ComposeSongRequest, 'section' | 'task'>

/** Asking for music in words, and the conversation around it. */
export function useComposer({ latest, edit, turns, setTurns, settings, onNeedSetup, onDone }: Args) {
  const [busy, setBusy] = useState(false)
  const progress = useAiProgress('composeSong', busy)
  const now = useRef({ turns, settings, onDone, onNeedSetup })
  now.current = { turns, settings, onDone, onNeedSetup }

  const send = useCallback(async (prompt: string, ask: SongAsk = {}, ready = false): Promise<boolean> => {
    const { turns, settings } = now.current
    if (!settings.hasApiKey && !ready) {
      // Ask for sign-in at the moment it's needed, then carry on with this prompt.
      now.current.onNeedSetup(() => void send(prompt, ask, true))
      return false
    }
    const history = turns.filter((t) => !t.error).map(({ role, text }) => ({ role, text }))
    setTurns((t) => [...t, { role: 'user', text: prompt }])
    setBusy(true)
    const before = latest.current
    const res = await api.ai('composeSong', { prompt, project: before, history, ...ask })
    setBusy(false)
    if (!res.ok) {
      setTurns((t) => [...t, { role: 'assistant', text: res.error, error: true }])
      return false
    }
    // Words typed and takes recorded meanwhile are newer than what the AI was given.
    edit((p) => creditAi({ ...res.project, ai: p.ai, lyrics: p.lyrics, lanes: p.lanes === before.lanes ? res.project.lanes : p.lanes }, 'notes'))
    setTurns((t) => [...t, { role: 'assistant', text: res.message }])
    now.current.onDone(res.project)
    return true
  }, [edit, latest, setTurns])

  const cancel = useCallback(() => void api.cancelAi('composeSong'), [])
  return { busy, progress, send, cancel }
}
