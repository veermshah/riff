import type { Place, ReadyItem } from '@shared/readiness'
import { useStudio } from '../../hooks/studio'
import type { Release } from '../../hooks/useRelease'
import { Out } from './bits'

const WORDS = { ok: 'Good', fix: 'Fix this', think: 'Think about it', wait: 'Not checked' }
const ORDER = { fix: 0, wait: 1, think: 2, ok: 3 }

/** Everything a distributor sends songs back for, checked beforehand. */
export function Ready({ release, go }: { release: Release; go: (to: Place) => void }) {
  const { project, work, working } = useStudio()
  const { items, facts, master } = release
  const count = (s: ReadyItem['state']) => items.filter((i) => i.state === s).length
  const [fix, think] = [count('fix'), count('think')]
  const listen = () => work('Listening to the whole song…', async (ctl) => { await master(ctl) }, true)

  return (
    <section className="rel-ready">
      <h3>Is it ready?</h3>
      <div className="setup-row">
        {!facts && <button className="primary" disabled={!!working || !project.slots.length} onClick={() => void listen()}>Listen to the finished song</button>}
        <span role="status">
          {fix ? `${fix} ${fix === 1 ? 'thing' : 'things'} to fix${think ? `, ${think} to think about` : ''}.` : !facts ? 'Riff plays through the finished song and measures its length, loudness, peaks and silence.' : think ? `Ready to send. There ${think === 1 ? 'is one thing' : `are ${think} things`} to think about first.` : 'Ready to send.'}
        </span>
      </div>
      <ul className="rel-list">
        {[...items].sort((a, b) => ORDER[a.state] - ORDER[b.state]).map((i) => (
          <li key={i.id} className={i.state}>
            <span className="rel-state">{WORDS[i.state]}</span>
            <div>
              <strong>{i.title}</strong>
              <p>{i.text}{i.source && <> <Out href={i.source}>Where this comes from</Out></>}</p>
            </div>
            {i.go && <button onClick={() => go(i.go!.to)}>{i.go.label}</button>}
          </li>
        ))}
      </ul>
    </section>
  )
}
