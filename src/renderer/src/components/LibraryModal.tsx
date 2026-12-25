import { useEffect, useState } from 'react'
import { cloneProject, songSeconds } from '@shared/project'
import { freshRelease } from '@shared/release'
import { copyAudio } from '../lib/audioStore'
import { ago, clock } from '../lib/format'
import { useAccount } from '../hooks/useAccount'
import { deleteSong, listSongs, loadSong, onSongs, saveSong, type SongRecord } from '../lib/library'
import { copyRelease, forgetRelease } from '../lib/releaseStore'
import { CloseIcon } from './Icons'

interface Props {
  openId: string
  onOpen: (r: SongRecord) => void
  onNew: () => void
  onOpenFile: () => void
  onClose: () => void
}

/** Every song on this computer. */
export function LibraryModal({ openId, onOpen, onNew, onOpenFile, onClose }: Props) {
  const [songs, setSongs] = useState<SongRecord[] | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  const refresh = () => void listSongs().then(setSongs)
  useEffect(() => {
    refresh()
    // Songs can also arrive from another computer while you look.
    return onSongs((_id, synced) => { if (synced) refresh() })
  }, [])
  const { user } = useAccount()
  // The list may be a moment behind the song itself.
  const openFresh = async (r: SongRecord) => onOpen((await loadSong(r.project.id)) ?? r)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const duplicate = async (r: SongRecord) => {
    const { project, takes } = cloneProject(r.project)
    for (const [from, to] of takes) await copyAudio(from, to)
    await copyRelease(r.project.id, project.id)
    await saveSong({ ...r, project: { ...project, title: `${project.title} copy`, release: freshRelease(project.release) }, updatedAt: Date.now() }, false)
    refresh()
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal wide" role="dialog" aria-label="Your songs" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Your songs</h2>
          <span className="spacer" />
          <button onClick={onOpenFile}>Open a file…</button>
          <button className="primary" onClick={onNew}>New song</button>
          <button className="icon" onClick={onClose} title="Close" aria-label="Close"><CloseIcon /></button>
        </div>
        <ul className="songs">
          {songs?.map((r) => (
            <li key={r.project.id} className={r.project.id === openId ? 'on' : ''}>
              <button className="song" onClick={() => (r.project.id === openId ? onClose() : void openFresh(r))}>
                <strong>{r.project.title}</strong>
                <span>{clock(songSeconds(r.project))} · {r.project.bpm} BPM · {r.project.key} · {r.project.id === openId ? 'open now' : `changed ${ago(r.updatedAt)}`}</span>
              </button>
              {deleting === r.project.id ? (
                <>
                  <button className="danger" onClick={() => void deleteSong(r.project.id).then(() => { void forgetRelease(r.project.id); setDeleting(null); refresh() })}>{user ? 'Delete on all your computers' : 'Delete for good'}</button>
                  <button onClick={() => setDeleting(null)}>Keep</button>
                </>
              ) : (
                <>
                  <button onClick={() => void duplicate(r)}>Copy</button>
                  <button disabled={r.project.id === openId} title={r.project.id === openId ? 'Open another song first' : 'Delete this song and its recordings'} onClick={() => setDeleting(r.project.id)}>Delete</button>
                </>
              )}
            </li>
          ))}
          {songs?.length === 0 && <li className="muted">Nothing here yet. Songs are saved on their own as you work.</li>}
        </ul>
      </div>
    </div>
  )
}
