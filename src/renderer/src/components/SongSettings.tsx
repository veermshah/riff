import { songSeconds, type Project } from '@shared/project'
import { clamp } from '@shared/song'
import type { Edit } from '../hooks/useProject'
import { clock } from '../lib/format'
import { Popover } from './Popover'

const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'].flatMap((n) => [`${n} major`, `${n} minor`])

/** The tempo / key / length readout (like GarageBand's LCD); click to change. */
export function SongSettings({ project, edit, disabled }: { project: Project; edit: Edit; disabled?: boolean }) {
  const { bpm, key, swing } = project
  const setBpm = (v: number) => edit((p) => ({ ...p, bpm: clamp(Math.round(v) || p.bpm, 40, 220) }))
  const recorded = project.lanes.some((l) => l.clips.length)

  return (
    <Popover
      className="lcd"
      disabled={disabled}
      title="Tempo, key and swing"
      label={<><span><b>{bpm}</b> BPM</span> <span><b>{key}</b></span> <span><b>{clock(songSeconds(project))}</b></span></>}
    >
      {() => (
        <div className="song-settings">
          <div className="ss-field">
            <span className="ss-label">Tempo</span>
            <div className="stepper">
              <button onClick={() => setBpm(bpm - 5)} title="5 BPM slower">−</button>
              <input type="number" min={40} max={220} key={bpm} defaultValue={bpm} aria-label="Tempo" onBlur={(e) => setBpm(+e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') setBpm(+e.currentTarget.value) }} />
              <button onClick={() => setBpm(bpm + 5)} title="5 BPM faster">+</button>
              <span>BPM</span>
            </div>
            {recorded && <small>Recordings keep their speed. After a big change they need singing again.</small>}
          </div>
          <div className="ss-field">
            <span className="ss-label">Key</span>
            <select value={KEYS.includes(key) ? key : ''} onChange={(e) => edit((p) => ({ ...p, key: e.target.value }))}>
              {!KEYS.includes(key) && <option value="">{key}</option>}
              {KEYS.map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
          </div>
          <div className="ss-field">
            <span className="ss-label">Swing <em>{Math.round(swing * 200)}%</em></span>
            <input type="range" min={0} max={0.5} step={0.01} value={swing} onChange={(e) => edit((p) => ({ ...p, swing: +e.target.value }), false)} />
          </div>
        </div>
      )}
    </Popover>
  )
}
