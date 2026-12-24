import { useEffect, useState } from 'react'
import { bestDownload, systemOf, type Download, type System } from '@shared/downloads'
import { isDesktop } from '../lib/api'
import { askForRelease, type Newest } from '../lib/releases'
import { DownloadLink, DownloadModal } from './DownloadModal'
import '../styles/downloads.css'

interface UaData { getHighEntropyValues?(hints: string[]): Promise<{ architecture?: string }> }

const SYSTEM = systemOf(navigator.userAgent, navigator.maxTouchPoints)
const NAMES: Record<System, string> = { mac: 'Mac', windows: 'Windows', linux: 'Linux' }

/** Where to get the desktop app, shown on the start screen of the website. */
export function DownloadSection() {
  return isDesktop ? null : <Section />
}

function Section() {
  const [newest, setNewest] = useState<Newest | null>(null)
  const [best, setBest] = useState<Download | null>(() => SYSTEM && bestDownload(SYSTEM))
  /** `next` is right after pressing Download, when the first-open steps are what matters. */
  const [open, setOpen] = useState<false | 'all' | 'next'>(false)

  useEffect(() => void askForRelease().then(setNewest), [])
  // Chrome and Edge say which chip the computer has; Safari and Firefox don't.
  useEffect(() => {
    const { userAgentData } = navigator as Navigator & { userAgentData?: UaData }
    if (SYSTEM) void userAgentData?.getHighEntropyValues?.(['architecture']).then((d) => setBest(bestDownload(SYSTEM, d.architecture))).catch(() => {})
  }, [])

  const none = newest === 'none'
  return (
    <section className={`get-app${newest ? '' : ' asking'}`} aria-label="The desktop app">
      <img src={`${import.meta.env.BASE_URL}icon.png`} alt="" width={64} height={64} />
      <div className="get-app-words">
        <h2>{none ? 'The desktop app is coming soon' : `Riff for ${SYSTEM && best ? NAMES[SYSTEM] : 'your computer'}`}</h2>
        <p>
          {none ? 'Free, for Mac, Windows and Linux. ' : 'Free. '}
          It adds AI backing music, ChatGPT sign-in and YouTube upload to what you see here.
        </p>
      </div>
      <div className="get-app-go">
        {!none && best && newest && <DownloadLink className="get" file={best} newest={newest} onGo={() => setOpen('next')}>Download</DownloadLink>}
        <button className="link" onClick={() => setOpen('all')}>{none ? 'What it will add' : best ? 'Other computers and help' : 'See the downloads'}</button>
      </div>
      {open && <DownloadModal newest={newest ?? 'unknown'} best={best} next={open === 'next'} onClose={() => setOpen(false)} />}
    </section>
  )
}
