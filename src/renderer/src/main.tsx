import './styles.css' // First, so each feature's own styles can build on it.
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { Rescue } from './components/Rescue'
import type { Tab } from './hooks/studio'
import { listSongs, openLibrary, type SongRecord } from './lib/library'

function Root({ first, library }: { first: SongRecord; library: boolean }) {
  const [open, setOpen] = useState<{ record: SongRecord; n: number; tab?: Tab }>({ record: first, n: 0 })
  const [hasLibrary, setHasLibrary] = useState(library)
  // A new key gives every song its own undo history, player and conversation.
  return <App key={open.n} record={open.record} startTab={open.tab} hasLibrary={hasLibrary} onOpen={(record, tab) => { setOpen((o) => ({ record, tab, n: o.n + 1 })); setHasLibrary(true) }} />
}

// The piano roll and the reels are drawn on canvas, so the fonts have to be there first.
const fonts = ['16px "Shrikhand"', '16px "Courier Prime"', 'bold 16px "Courier Prime"'].map((f) => document.fonts.load(f))
void Promise.all([openLibrary(), Promise.allSettled(fonts)]).then(async ([first]) => {
  const library = (await listSongs()).length > 0
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Rescue>
        <Root first={first} library={library} />
      </Rescue>
    </StrictMode>
  )
})
