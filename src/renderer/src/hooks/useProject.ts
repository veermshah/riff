import { useCallback, useEffect, useRef, useState } from 'react'
import { isBlank, type Project } from '@shared/project'
import type { ChatTurn } from '@shared/ipc'
import { saveSong, type SongRecord } from '../lib/library'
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

  const pending = useRef<(() => void) | null>(null)
  const first = useRef(true)
  useEffect(() => {
    // Opening a song is not a change to it.
    if (first.current) {
      first.current = false
      return
    }
    if (isBlank(project) && !turns.length) return
    const write = () => {
      pending.current = null
      void saveSong({ project, turns: turns.filter((t) => !t.error), updatedAt: Date.now() }).then((ok) => setSaved(ok))
    }
    pending.current = write
    const id = window.setTimeout(write, 400)
    return () => window.clearTimeout(id)
  }, [project, turns])

  // Don't lose the last moments when the page closes or another song opens.
  useEffect(() => {
    const flush = () => pending.current?.()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])

  return { project, latest, edit, history, turns, setTurns, saved }
}
