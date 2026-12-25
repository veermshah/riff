import { useEffect, useState } from 'react'
import type { NewVersion as Found } from '@shared/appShell'
import { useStudio } from '../hooks/studio'
import { api } from '../lib/api'
import '../styles/downloads.css'

/** One quiet line in the desktop app when a newer Riff is ready, or can be downloaded. */
export function NewVersion() {
  const { recorder, composer, working } = useStudio()
  const [found, setFound] = useState<Found | null>(null)
  useEffect(() => {
    void api.desktop?.call('version:new').then(setFound)
    return api.desktop?.on('version:found', setFound)
  }, [])

  if (!found) return null
  const busy = recorder.busy || composer.busy || !!working
  return (
    <div className="new-version" role="status">
      {found.ready ? (
        <>
          <span>Riff {found.version} is ready. It goes in when you close Riff, and your songs stay where they are.</span>
          <button className="link" disabled={busy} title={busy ? 'Finish what you are doing first' : undefined} onClick={() => void api.desktop?.call('version:restart')}>Restart now</button>
          <button className="link" onClick={() => setFound(null)}>Later</button>
        </>
      ) : (
        <>
          <span>Riff {found.version} is out. You have {found.current}, and this copy can’t update itself. Your songs stay where they are when you update.</span>
          <button className="link" onClick={() => { void api.desktop?.call('version:get'); setFound(null) }}>Go to the download</button>
          <button className="link" onClick={() => { void api.desktop?.call('version:skip'); setFound(null) }}>Not now</button>
        </>
      )}
    </div>
  )
}
