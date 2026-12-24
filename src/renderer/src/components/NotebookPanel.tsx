import { useCallback, useEffect, useMemo, useState } from 'react'
import { type IdeaNote } from '@shared/notes'
import { useStudio } from '../hooks/studio'
import { store } from '../lib/api'
import { listNotes, onNotes } from '../lib/notebook'
import { NoteList } from './NoteList'
import { PlanSheet } from './PlanSheet'
import '../styles/notebook.css'

const OPEN = 'riff.notebook.open'
/** Have the notebook open the next time the Write tab shows. */
export const openNotebook = () => store.set(OPEN, '1')

/** Notes picked for a song, kept while other tabs are open. */
const pickedFor = new Map<string, string[]>()

/** Notes, ideas and the plan for the song, shown in the Write tab. */
export function NotebookPanel() {
  const { project } = useStudio()
  const [open, setOpen] = useState(() => store.get(OPEN) === '1')
  const [notes, setNotes] = useState<IdeaNote[] | null>(null)
  const [picked, setPicked] = useState<string[]>(() => pickedFor.get(project.id) ?? project.idea?.notes ?? [])

  useEffect(() => {
    const load = () => void listNotes().then(setNotes)
    load()
    return onNotes(load)
  }, [])

  const toggle = () => {
    store.set(OPEN, open ? null : '1')
    setOpen(!open)
  }

  const pick = useCallback((ids: string[]) => {
    pickedFor.set(project.id, ids)
    setPicked(ids)
  }, [project.id])

  const count = notes?.length ?? 0
  // Notes deleted since they were picked no longer count.
  const live = useMemo(() => (notes ? picked.filter((id) => notes.some((n) => n.id === id)) : picked), [notes, picked])
  const { idea } = project
  return (
    <div className={`notebook${open ? ' open' : ''}`}>
      <header className="nb-bar">
        <h2>Notebook</h2>
        {!open && (
          <p>
            {idea ? <><b>{idea.title || project.title}</b>{idea.theme && <>: {idea.theme}</>}</>
              : count ? `${count} ${count === 1 ? 'note' : 'notes'}. Pick some and plan this song from them.`
              : 'Bring in your notes and loose thoughts, and plan the song from them.'}
          </p>
        )}
        <span className="spacer" />
        <button className={open || count ? '' : 'primary'} aria-expanded={open} onClick={toggle}>{open ? 'Close the notebook' : 'Open the notebook'}</button>
      </header>
      {open && (
        <div className="nb-pages">
          <NoteList notes={notes} picked={live} onPick={pick} />
          <PlanSheet notes={notes ?? []} picked={live} onPick={pick} />
        </div>
      )}
    </div>
  )
}
