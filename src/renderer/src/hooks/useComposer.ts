import { useCallback, useEffect, useRef, useState } from 'react'
import { creditAi } from '@shared/backing'
import { AI_NAMES } from '@shared/chatgpt'
import type { AiProgress, Settings } from '@shared/ipc'
import type { ComposeSongRequest, ComposeSongResult } from '@shared/songwriter'
import { adoptRewrite, type Project } from '@shared/project'
import { api } from '../lib/api'
import { balanceLevels } from '../lib/balance'
import { loadSong, saveSong } from '../lib/library'
import { notesOf } from '../lib/notebook'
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
  /** Resolves once nothing is being recorded. */
  whenIdle: () => Promise<void>
  /** Called instead of composing when there is no way to reach an AI yet. */
  onNeedSetup: (retry: () => void) => void
  onDone: (project: Project) => void
}

export type SongAsk = Pick<ComposeSongRequest, 'section' | 'task' | 'part'>

/** Instruments that are new in a song come in at the right level. If that can't be measured, the song is still fine to hear. */
async function leveled(given: Project, written: Project): Promise<Project> {
  const fresh = written.parts.filter((x) => !given.parts.some((o) => o.id === x.id)).map((x) => x.id)
  return fresh.length ? balanceLevels(written, fresh).catch(() => written) : written
}

// Rewrites under way, by song. They outlive the screen: open another song in
// the meantime and the result still lands where it belongs.
const jobs = new Map<string, Promise<boolean>>()
type Land = (given: Project, res: ComposeSongResult) => Promise<void>
const screens = new Map<string, Land>()

const land: Land = (given, res) => (screens.get(given.id) ?? shelve)(given, res)

/** Put a result into a song that isn't open. */
const shelve: Land = async (given, res) => {
  const r = res.ok && (await loadSong(given.id))
  if (!r || !res.ok) return
  await saveSong({
    project: adoptRewrite(r.project, res.project, given), turns: [...r.turns, { role: 'assistant', text: res.message }], updatedAt: Date.now()
  }, false)
}

/** Asking for music in words, and the conversation around it. */
export function useComposer({ latest, edit, turns, setTurns, settings, whenIdle, onNeedSetup, onDone }: Args) {
  const [busy, setBusy] = useState(false)
  /** Finished, but someone is singing. */
  const [held, setHeld] = useState(false)
  /** Written, and being mixed. */
  const [mixing, setMixing] = useState(false)
  const progress = useAiProgress('composeSong', busy)
  const now = useRef({ turns, settings, onDone, onNeedSetup, whenIdle })
  now.current = { turns, settings, onDone, onNeedSetup, whenIdle }

  useEffect(() => {
    const { id } = latest.current
    const here: Land = async (given, res) => {
      if (res.ok) {
        // New music under a take that is being sung would ruin it.
        setHeld(true)
        await now.current.whenIdle()
        setHeld(false)
        if (screens.get(id) !== here) return land(given, res)
        const next = adoptRewrite(latest.current, res.project, given)
        edit((p) => adoptRewrite(p, res.project, given))
        now.current.onDone(next)
      }
      setBusy(false)
      setTurns((t) => [...t, res.ok ? { role: 'assistant', text: res.message } : { role: 'assistant', text: res.error, error: true }])
    }
    screens.set(id, here)
    if (jobs.has(id)) setBusy(true)
    return () => { if (screens.get(id) === here) screens.delete(id) }
  }, [edit, latest, setTurns])

  const send = useCallback(async (prompt: string, ask: SongAsk = {}, ready = false): Promise<boolean> => {
    const { turns, settings } = now.current
    if (!settings.ai && !ready) {
      // Ask for sign-in at the moment it's needed, then carry on with this prompt.
      now.current.onNeedSetup(() => void send(prompt, ask, true))
      return false
    }
    const history = turns.filter((t) => !t.error).map(({ role, text }) => ({ role, text }))
    setTurns((t) => [...t, { role: 'user', text: prompt }])
    setBusy(true)
    const given = latest.current
    const by = api.getSettings().then((s) => AI_NAMES[s.ai ?? 'anthropic'])
    const job = notesOf(given.idea).then((notes) => api.ai('composeSong', { prompt, project: given, history, notes, ...ask }))
      .catch((err): ComposeSongResult => ({ ok: false, error: err instanceof Error ? err.message : String(err) }))
      .then(async (res) => {
        if (res.ok) {
          setMixing(true)
          res = { ...res, project: await leveled(given, creditAi(res.project, 'notes', await by)) }
          setMixing(false)
        }
        if (jobs.get(given.id) === job) jobs.delete(given.id)
        await land(given, res)
        return res.ok
      })
    jobs.set(given.id, job)
    return job
  }, [latest, setTurns])

  const cancel = useCallback(() => void api.cancelAi('composeSong'), [])
  return { busy, held, progress: mixing ? { job: 'composeSong' as const, chars: 0, stage: 'Setting the levels' } : progress, send, cancel }
}
