import { MAX_SOUND, songSeconds, type Project } from '@shared/project'
import { clamp } from '@shared/song'
import type { Edit } from '../hooks/useProject'
import { clock } from '../lib/format'
import { Popover } from './Popover'

const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'].flatMap((n) => [`${n} major`, `${n} minor`])

/** The tempo / key / length readout (like GarageBand's LCD); click to change. */
export function SongSettings({ project, edit, disabled }: { project: Project; edit: Edit; disabled?: boolean }) {
  const { bpm, key, swing } = project
  const setSound = (text: string) => {
    const sound = text.replace(/\s+/g, ' ').trim()
    if (sound !== (project.sound ?? '')) edit((p) => ({ ...p, sound: sound || undefined }))
  }
  const setBpm = (v: number) => edit((p) => ({ ...p, bpm: clamp(Math.round(v) || p.bpm, 40, 220) }))
  const recorded = project.lanes.some((l) => l.clips.length)

  return (
    <Popover
      className="lcd"
      disabled={disabled}
      title="Tempo, key, swing and sound"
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
          <label className="ss-field ss-sound">
            <span className="ss-label">Sound</span>
            <textarea key={project.sound} rows={4} maxLength={MAX_SOUND} defaultValue={project.sound} placeholder="Clean electric guitar with a little grit, dry live drums, laid back, close and warm" onBlur={(e) => setSound(e.target.value)} />
            <small>What everything written from now on should sound like. The AI band uses it too.</small>
          </label>
        </div>
      )}
    </Popover>
  )
}
