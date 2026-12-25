import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Project } from '@shared/project'
import { uniqueId } from '@shared/song'
import { copyTitle, fingerprint } from '@shared/sync'
import { accountState, onAccount, onAccountNews, resumeSync, startAccount } from '../lib/account'
import { setOpenSong } from '../lib/collections'
import { loadSong, saveSong, type SongRecord } from '../lib/library'
import { computerName, homeOf } from '../lib/syncStore'
import type { Edit, Turn } from './useProject'

export const useAccount = () => useSyncExternalStore(onAccount, accountState)

interface Args {
  record: SongRecord
  latest: React.RefObject<Project>
  turns: Turn[]
  edit: Edit
  /** Resolves to whether this window is the one working on the song. */
  hold: () => Promise<boolean>
  elsewhere: boolean
  /** Someone is singing: nothing may change under them. */
  recording: boolean
  flash: (msg: string) => void
  /** Carry on in another song without leaving the screen you're on. */
  moveTo: (r: SongRecord) => void
}

/** Lets syncing reach the song on screen: read its newest version, and change it only when that is safe. */
export function useSyncedSong(args: Args) {
  const now = useRef(args)
  now.current = args
  const { record, hold, recording } = args

  useEffect(() => {
    startAccount()
    return onAccountNews((msg) => now.current.flash(msg))
  }, [])

  useEffect(() => {
    const { id } = record.project
    let ready = false
    let live = true
    const read = (): SongRecord => ({ project: now.current.latest.current, turns: now.current.turns.filter((t) => !t.error), updatedAt: Date.now() })
    const off = setOpenSong({
      id,
      read,
      free: () => ready && !now.current.recording && !now.current.elsewhere,
      change(same, next, by) {
        let done = false
        now.current.edit((p) => {
          done = same(p)
          return done ? next : p
        })
        if (done) now.current.flash(`Brought up to date with your changes on ${by || 'another computer'}.`)
        return done
      },
      moveTo: (copy) => now.current.moveTo(copy)
    })
    void (async () => {
      if (!(await hold())) return
      // The song may have been brought up to date between picking it from the list and getting hold of it.
      const stored = await loadSong(id)
      if (!live) return
      const was = fingerprint(record.project)
      if (stored && fingerprint(stored.project) !== was && fingerprint(stored.project) !== fingerprint(now.current.latest.current)) {
        if (fingerprint(now.current.latest.current) === was) now.current.edit(() => stored.project, false)
        // Changed here in that same moment: keep both.
        else await saveSong({ ...stored, project: { ...stored.project, id: uniqueId('song'), title: copyTitle(stored.project.title, await computerName()) } }, false)
      }
      ready = true
      resumeSync()
    })()
    return () => {
      live = false
      off()
    }
  }, [record, hold])

  useEffect(() => { if (!recording) resumeSync() }, [recording])
}

/** The computers that have the recordings of these takes, as far as is known. */
export function useHomes(takes: string[]): string[] {
  const [homes, setHomes] = useState<string[]>([])
  const key = takes.join(' ')
  useEffect(() => {
    let live = true
    void Promise.all(key.split(' ').filter(Boolean).map(homeOf)).then((found) => {
      if (live) setHomes([...new Set(found.filter((h): h is string => !!h))])
    })
    return () => { live = false }
  }, [key])
  return homes
}
