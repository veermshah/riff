import { useRef, useState } from 'react'
import type { Place, ReadyItem } from '@shared/readiness'
import { useStudio } from '../hooks/studio'
import { useRelease } from '../hooks/useRelease'
import { Cover } from './release/Cover'
import { Details } from './release/Details'
import { Ready } from './release/Ready'
import { SoundCloud } from './release/SoundCloud'
import { Stores } from './release/Stores'
import { YouTube } from './release/YouTube'
import { longDate, Out, Picture } from './release/bits'
import '../styles/release.css'

type Step = 'details' | 'cover' | 'ready' | 'stores' | 'youtube' | 'soundcloud'
const STEPS: [Step, string][] = [['details', 'Details'], ['cover', 'Cover'], ['ready', 'Check'], ['stores', 'Spotify'], ['youtube', 'YouTube'], ['soundcloud', 'SoundCloud']]
const STATUS = { draft: 'Not sent yet', sent: 'Sent', review: 'In review', returned: 'Sent back to you', live: 'Out now' }

/** Get the song ready for Spotify, YouTube and SoundCloud. */
export function ReleaseTab() {
  const { project } = useStudio()
  // Names and pictures belong to one song; start fresh with another.
  return <Centre key={project.id} />
}

function Centre() {
  const { project, setTab } = useStudio()
  const release = useRelease()
  const { info, cover, items } = release
  const [step, setStep] = useState<Step>('details')
  const top = useRef<HTMLDivElement>(null)

  const open = (s: Step, then?: string) => {
    setStep(s)
    requestAnimationFrame(() => (then ? document.getElementById(then) : top.current)?.scrollIntoView({ block: 'start' }))
  }
  const go = (to: Place) => {
    if (to === 'details' || to === 'cover') open(to)
    else if (to === 'ai') open('details', 'rel-ai')
    else setTab(to)
  }
  const toFix = (of: (i: ReadyItem) => boolean) => items.filter((i) => i.state === 'fix' && of(i)).length
  const left = { details: toFix((i) => i.go?.to === 'details' || i.go?.to === 'ai'), cover: toFix((i) => i.id === 'cover'), ready: toFix(() => true), stores: 0, youtube: 0, soundcloud: 0 }

  return (
    <div className="sheet">
      <main className="arrange release">
        <div className="rel-top" ref={top}>
          <div className="rel-sleeve">{cover ? <Picture file={cover.file} size={132} label="Your cover" /> : <span>No cover yet</span>}</div>
          <div className="rel-name">
            <h2>{project.title.trim() || 'Untitled'}</h2>
            <p>{info.artist || 'No artist name yet'}{info.date && `, ${longDate(info.date)}`}</p>
            <p className={`rel-status ${info.status}`}>{STATUS[info.status]}{info.spotifyArtist && <>, <Out href={info.spotifyArtist}>your page on Spotify</Out></>}</p>
          </div>
        </div>
        <nav className="rel-steps" aria-label="Release steps">
          {STEPS.map(([id, name], i) => (
            <button key={id} className={step === id ? 'on' : ''} aria-current={step === id ? 'step' : undefined} onClick={() => open(id)}>
              <span className="rel-n">{i + 1}</span> {name}{left[id] > 0 && <span className="rel-todo">{left[id]} to fix</span>}
            </button>
          ))}
        </nav>
        {step === 'details' && <Details release={release} />}
        {step === 'cover' && <Cover release={release} />}
        {step === 'ready' && <Ready release={release} go={go} />}
        {step === 'stores' && <Stores release={release} go={go} check={() => open('ready')} />}
        {step === 'youtube' && <YouTube release={release} go={go} />}
        {step === 'soundcloud' && <SoundCloud release={release} />}
      </main>
    </div>
  )
}
