import { useEffect, useRef, useState } from 'react'
import type { MenuPick } from '@shared/appShell'
import type { PickedFile } from '@shared/ipc'
import { isTextEntry } from '../components/KeyboardPanel'
import { api } from '../lib/api'

interface Args {
  /** Whether another song may be opened now. Not while recording. */
  free: boolean
  onFile: (file: PickedFile) => Promise<void>
  onError: (message: string) => void
  onMenu: (pick: MenuPick) => void
}

/** The desktop app's own ways in: files opened from the system, and the application menu. */
export function useAppShell(args: Args) {
  const { desktop } = api
  const latest = useRef(args)
  latest.current = args

  // Something may already be waiting when the page opens.
  const [waiting, setWaiting] = useState(!!desktop)
  useEffect(() => desktop?.on('files:waiting', () => setWaiting(true)), [desktop])
  useEffect(() => {
    if (!args.free || !waiting) return
    setWaiting(false)
    void desktop?.call('files:next').then(async (file) => {
      if (!file) return
      if ('error' in file) latest.current.onError(file.error)
      else await latest.current.onFile(file)
      // Several files can be opened at once. Opening a song starts this page
      // afresh, which asks again by itself; this is for a file that failed.
      setWaiting(true)
    })
  }, [args.free, waiting, desktop])

  useEffect(() => desktop?.on('menu:pick', (pick) => {
    const typing = document.activeElement && isTextEntry(document.activeElement)
    if (typing && pick !== 'save') document.execCommand(pick)
    else latest.current.onMenu(pick)
  }), [desktop])
}
