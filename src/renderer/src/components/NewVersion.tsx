import { useEffect, useState } from 'react'
import type { NewVersion as Found } from '@shared/appShell'
import { api } from '../lib/api'
import '../styles/downloads.css'

/** One quiet line in the desktop app when there is a newer Riff to download. */
export function NewVersion() {
  const [found, setFound] = useState<Found | null>(null)
  useEffect(() => {
    void api.desktop?.call('version:new').then(setFound)
    return api.desktop?.on('version:found', setFound)
  }, [])

  if (!found) return null
  return (
    <div className="new-version" role="status">
      <span>Riff {found.version} is out. You have {found.current}. Your songs stay where they are when you update.</span>
      <button className="link" onClick={() => { void api.desktop?.call('version:get'); setFound(null) }}>Go to the download</button>
      <button className="link" onClick={() => { void api.desktop?.call('version:skip'); setFound(null) }}>Not now</button>
    </div>
  )
}
