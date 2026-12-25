import { useState } from 'react'
import { isDrumKit, isBassRole } from '@shared/instruments'
import type { Track } from '@shared/song'
import { showVersion } from '@shared/versions'
import { useStudio } from '../hooks/studio'
import '../styles/part.css'

const IDEAS: [string, string][] = [
  ['Busier', 'busier, with more going on between the main hits'],
  ['Simpler', 'simpler, with more space'],
  ['Catchier', 'catchier: a clear idea that repeats and sticks'],
  ['New idea', 'something different from what it plays now, that still fits the song']
]
const OWN: Record<'drums' | 'bass' | 'other', [string, string]> = {
  drums: ['More fills', 'with fills that lead into the next section, and a change every 4 bars'],
  bass: ['More groove', 'groovier: lock to the kick, leave gaps and lead into the chord changes'],
  other: ['Answer my voice', 'an answer to the singing: quiet while the words are sung, playing in the gaps']
}

/** Have one instrument written again, and flip between what it played before. Everything else stays. */
export function PartChange({ part }: { part: Track }) {
  const { project, edit, composer, withAi, player, recorder } = useStudio()
  const [text, setText] = useState('')
  const [all, setAll] = useState(false)
  const { section } = player
  const several = project.sections.length > 1
  const versions = project.versions?.[part.id]
  const busy = composer.busy || recorder.busy
  const own = OWN[isDrumKit(part.instrument) ? 'drums' : isBassRole(part.instrument) ? 'bass' : 'other']

  const ask = (what: string) => {
    if (!what.trim() || busy) return
    const where = several ? (all ? ' in the whole song' : ` in the ${section.name}`) : ''
    withAi(() => void composer.send(`Change only the ${part.name}${where}: ${what.trim()}`, { task: 'part', part: part.id, ...(all && several ? {} : { section: section.id }) }))
    setText('')
  }

  return (
    <div className="part-change">
      {part.locked ? <span className="part-note">Locked, so nobody changes it but you. Click the lock to let an AI rewrite it.</span> : (
        <form onSubmit={(e) => { e.preventDefault(); ask(text) }}>
          <div className="part-ideas" role="group" aria-label={`Ideas for the ${part.name}`}>
            {[...IDEAS, own].map(([name, what]) => <button type="button" key={name} className="chip" disabled={busy} onClick={() => ask(`make it ${what}`)}>{name}</button>)}
          </div>
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} placeholder={`Say how the ${part.name} should change`} aria-label={`How the ${part.name} should change`} />
          {several && (
            <div className="seg small" role="group" aria-label="Where to change it">
              <button type="button" className={all ? '' : 'on'} aria-pressed={!all} onClick={() => setAll(false)}>{section.name}</button>
              <button type="button" className={all ? 'on' : ''} aria-pressed={all} onClick={() => setAll(true)}>Whole song</button>
            </div>
          )}
          <button type="submit" disabled={busy || !text.trim()}>Change it</button>
        </form>
      )}
      {versions && versions.list.length > 1 && (
        <div className="part-versions">
          <span id={`v-${part.id}`}>Version</span>
          <div className="seg small" role="group" aria-labelledby={`v-${part.id}`}>
            {versions.list.map((_, i) => (
              <button key={i} className={i === versions.playing ? 'on' : ''} aria-pressed={i === versions.playing} disabled={recorder.busy} onClick={() => edit((p) => showVersion(p, part.id, i))}>{i + 1}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
