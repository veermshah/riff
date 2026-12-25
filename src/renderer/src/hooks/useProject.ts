import { useCallback, useEffect, useRef, useState } from 'react'
import { isBlank, type Project } from '@shared/project'
import type { ChatTurn } from '@shared/ipc'
import { saveSong, type SongRecord } from '../lib/library'
import { holdSong, onSongTaken } from '../lib/songLock'
import { useHistory } from './useHistory'

export type Turn = ChatTurn & { error?: boolean }

/** `record: false` is for changes that shouldn't each be an undo step, like dragging a slider. */
export type Edit = (change: (p: Project) => Project, record?: boolean) => void

/** The open song: its history, its conversation, and saving both as they change. */
export function useProject(record: SongRecord) {
  const history = useHistory<Project>(record.project)
  const project = history.present
  const [turns, setTurns] = useState<Turn[]>(record.turns)
  const [saved, setSaved] = useState(record.updatedAt > 0 && !isBlank(record.project))

  const { set, replace } = history
  const edit = useCallback<Edit>((change, undoable = true) => (undoable ? set(change) : replace(change)), [set, replace])

  // The newest version, for work that finishes after more edits have been made.
  const latest = useRef(project)
  latest.current = project

  /** Set when the song could not be stored on this computer. */
  const [unsaved, setUnsaved] = useState(false)
  const save = useCallback(async (r: SongRecord) => {
    const ok = await saveSong(r)
    setSaved(ok)
    setUnsaved(!ok)
    return ok
  }, [])

  // Another window may have this song open. Null until that is known.
  const { id } = record.project
  const mine = useRef<boolean | null>(null)
  const [elsewhere, setElsewhere] = useState(false)
  const pending = useRef<(() => void) | null>(null)
  /** Resolves to whether this window is the one working on the song. */
  const hold = useCallback(async () => {
    mine.current ??= await holdSong(id)
    setElsewhere(!mine.current)
    return mine.current
  }, [id])
  useEffect(() => {
    void hold()
    return onSongTaken((taken) => {
      if (taken !== id) return
      // The other window waits a moment for this.
      pending.current?.()
      mine.current = false
      setElsewhere(true)
    })
  }, [hold, id])

  const seen = useRef({ project, turns })
  useEffect(() => {
    // Opening a song is not a change to it.
    if (seen.current.project === project && seen.current.turns === turns) return
    seen.current = { project, turns }
    if (isBlank(project) && !turns.length) return
    const store = () => void save({ project, turns: turns.filter((t) => !t.error), updatedAt: Date.now() })
    const write = () => {
      pending.current = null
      if (mine.current) store()
      else if (mine.current === null) void hold().then((ok) => { if (ok) store() })
    }
    pending.current = write
    const timer = window.setTimeout(write, 400)
    return () => window.clearTimeout(timer)
  }, [project, turns, hold, save])

  // Don't lose the last moments when the page closes or another song opens.
  useEffect(() => {
    const flush = () => pending.current?.()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])

  const saveNow = useCallback(async () => (await hold()) && save({ project: latest.current, turns, updatedAt: Date.now() }), [hold, save, turns])

  return { project, latest, edit, history, turns, setTurns, saved, unsaved, saveNow, elsewhere, hold }
}
