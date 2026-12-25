import { useState } from 'react'
import { AiStatus } from './AiStatus'
import { DemoReel } from './DemoReel'
import { DownloadSection } from './DownloadSection'
import { KeycapIcon, NotebookIcon, PencilIcon, ReelIcon } from './Icons'

interface Props {
  busy: boolean
  progress: string
  error?: string | null
  onCreate: (prompt: string, whole: boolean) => void
  onCancel: () => void
  onPlayKeys: () => void
  onDemo: () => void
  onBlank: () => void
  onNotes: () => void
  onOpen: () => void
  onLibrary: (() => void) | null
}

// One tap fills the prompt with a full description you can still edit.
const STYLES = [
  { label: 'Lo-fi', prompt: 'A dusty lo-fi hip hop song at 84 bpm with jazzy keys and a lazy swing' },
  { label: 'House', prompt: 'A bouncy house groove at 124 bpm with offbeat hats and a piano stab' },
  { label: 'Synthwave', prompt: 'Dreamy synthwave at 100 bpm, big pads, a pulsing bass and an arpeggio' },
  { label: 'Trap', prompt: 'A dark trap beat at 140 bpm with rolling hi-hats, 808 bass and a bell melody' },
  { label: 'Techno', prompt: 'A driving techno track at 128 bpm with a rolling bassline and a hypnotic lead' },
  { label: 'Chill', prompt: 'A warm, chill ambient song at 80 bpm with soft pads and a gentle pluck melody' }
]

export function StartScreen({ busy, progress, error, onCreate, onCancel, onPlayKeys, onDemo, onBlank, onNotes, onOpen, onLibrary }: Props) {
  const [text, setText] = useState('')
  const [whole, setWhole] = useState(true)

  const create = () => {
    const p = text.trim()
    if (p && !busy) onCreate(p, whole)
  }

  if (busy) {
    return (
      <div className="start">
        <DemoReel busy />
        <div className="start-copy start-busy">
          <h1>Writing your song…</h1>
          <p>{progress}</p>
          <p>A whole song takes a few minutes. It starts playing as soon as it's ready.</p>
          <button className="link" onClick={onCancel}>Cancel</button>
        </div>
      </div>
    )
  }

  return (
    <div className="start">
      <DemoReel busy={false} />
      <div className="start-copy">
      <h1>What do you want to make?</h1>
      <p className="start-sub">Describe a vibe and get a full song to sing on. You can change anything after.</p>
      <form
        className="start-prompt"
        onSubmit={(e) => {
          e.preventDefault()
          create()
        }}
      >
        <textarea
          autoFocus={window.matchMedia('(min-width: 761px)').matches}
          rows={3}
          value={text}
          placeholder="e.g. a sleepy rainy-day beat with soft piano, or a new song with the feel of an artist you love"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              create()
            }
          }}
        />
        <div className="start-row">
          <div className="styles">
            {STYLES.map((s) => (
              <button
                key={s.label}
                type="button"
                className={`chip${text === s.prompt ? ' on' : ''}`}
                onClick={() => setText(s.prompt)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="start-make">
            <div className="seg small" role="group" aria-label="How much to write">
              <button type="button" className={whole ? 'on' : ''} onClick={() => setWhole(true)}>Full song</button>
              <button type="button" className={whole ? '' : 'on'} onClick={() => setWhole(false)}>Just a loop</button>
            </div>
            <button className="primary create" type="submit" disabled={!text.trim()}>
              Create song
            </button>
          </div>
        </div>
      </form>

      <AiStatus />
      {error && <p className="start-error">{error}</p>}

      <div className="start-paths four">
        <button className="path" onClick={onNotes}>
          <span className="path-icon"><NotebookIcon /></span>
          <strong>Start from your notes</strong>
          <span>Bring in your loose thoughts and lines, and plan a song from them.</span>
        </button>
        <button className="path" onClick={onPlayKeys}>
          <span className="path-icon"><KeycapIcon /></span>
          <strong>Play it yourself</strong>
          <span>Jam chords on your keyboard, then have the band built around you.</span>
        </button>
        <button className="path" onClick={onDemo}>
          <span className="path-icon"><ReelIcon /></span>
          <strong>Hear a demo</strong>
          <span>Open a finished loop and remix it.</span>
        </button>
        <button className="path" onClick={onBlank}>
          <span className="path-icon"><PencilIcon /></span>
          <strong>Start blank</strong>
          <span>Click notes into an empty track by hand.</span>
        </button>
      </div>
      <div className="start-links">
        {onLibrary && <button className="link" onClick={onLibrary}>Open one of your songs</button>}
        <button className="link" onClick={onOpen}>Open a project file</button>
      </div>
      <DownloadSection />
      </div>
    </div>
  )
}
