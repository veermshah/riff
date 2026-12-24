import { useState } from 'react'
import { MAX_LANES, type Lane, type Project, type Take } from '@shared/project'
import { flatten } from '@shared/project'
import { fullTune, type TuneSettings } from '@shared/song'
import { noteName, parseKey } from '@shared/theory'
import { addVoice, removeVoice, voicesOf } from '@shared/voiceLanes'
import { MAX_VOICES, PARTS, type VoicePart } from '@shared/vocals/parts'
import { TUNE_PRESETS, presetOf, vocalMelody, type TunePreset } from '@shared/vocals/tune'
import type { Edit } from '../hooks/useProject'
import { PencilIcon } from './Icons'
import '../styles/tune.css'

interface Props {
  project: Project
  take: Take
  /** `settled` marks a change that is one step to undo by itself; drags of a slider are joined up. */
  onTune: (t: TuneSettings, settled?: boolean) => void
  onEditNotes: () => void
}

const PRESETS: [TunePreset, string, string][] = [
  ['natural', 'Natural', 'Puts each note in tune and leaves the way you sang it'],
  ['pop', 'Pop', 'In tune and steady, like most records on the radio'],
  ['tight', 'Tight', 'Very steady, with half of your vibrato'],
  ['hard', 'Hard tune', 'The robotic effect: every note snaps flat']
]

/** How a recorded take is tuned. */
export function TuneControls({ project, take, onTune, onEditNotes }: Props) {
  const [fine, setFine] = useState(false)
  const { on } = take.tune
  const tune = fullTune(take.tune)
  const hasMelody = vocalMelody(flatten(project)).length > 0
  const scale = parseKey(project.key)
  const preset = presetOf(take.tune)
  const set = (patch: Partial<TuneSettings>, settled = true) => onTune({ ...tune, ...patch }, settled)
  const to = tune.notes ? 'notes' : tune.followMelody && hasMelody ? 'melody' : 'key'
  const edited = (take.edits?.notes?.length ?? 0) + (take.edits?.cuts?.length ?? 0) + (take.edits?.joins?.length ?? 0) > 0

  return (
    <div className="tune">
      <div className="tune-row">
        <label className="check tune-on"><input type="checkbox" checked={on} onChange={(e) => set({ on: e.target.checked })} /> Autotune</label>
        <div className="seg" role="group" aria-label="Sound">
          {PRESETS.map(([id, name, help]) => (
            <button key={id} className={on && preset === id ? 'on' : ''} aria-pressed={on && preset === id} title={help} onClick={() => set({ on: true, ...TUNE_PRESETS[id] })}>{name}</button>
          ))}
        </div>
        <button className="link" aria-expanded={fine} disabled={!on} onClick={() => setFine(!fine)}>{fine ? 'Hide details' : preset ? 'Adjust' : 'Your own setting'}</button>
        <span className="spacer" />
        <button onClick={onEditNotes} title="See every note you sang, and move the ones you want"><PencilIcon /> Edit notes</button>
      </div>
      {on && (
        <div className="tune-row">
          <span className="tune-label">Pull to</span>
          <div className="seg small" role="group" aria-label="Pull to">
            <button className={to === 'melody' ? 'on' : ''} aria-pressed={to === 'melody'} disabled={!hasMelody} title={hasMelody ? 'The notes of the Vocal track. Where you sang something else on purpose, the key is used' : 'Write a melody on a track called Vocal first'} onClick={() => set({ followMelody: true, notes: undefined })}>The Vocal melody</button>
            <button className={to === 'key' ? 'on' : ''} aria-pressed={to === 'key'} title="The nearest note of the song's key" onClick={() => set({ followMelody: false, notes: undefined })}>The key, {scale.name}</button>
            <button className={to === 'notes' ? 'on' : ''} aria-pressed={to === 'notes'} title="Only the notes you choose" onClick={() => set({ followMelody: false, notes: scale.steps.map((s) => (s + scale.tonic) % 12).sort((a, b) => a - b) })}>Notes I pick</button>
          </div>
          {tune.notes && (
            <div className="pitch-picks" role="group" aria-label="Notes to pull to">
              {Array.from({ length: 12 }, (_, n) => {
                const picked = tune.notes!.includes(n)
                return <button key={n} className={picked ? 'on' : ''} aria-pressed={picked} disabled={picked && tune.notes!.length === 1} onClick={() => set({ notes: picked ? tune.notes!.filter((x) => x !== n) : [...tune.notes!, n].sort((a, b) => a - b) })}>{noteName(n, scale)}</button>
              })}
            </div>
          )}
        </div>
      )}
      {on && fine && (
        <div className="tune-grid">
          <Dial name="Amount" low="As sung" high="On the note" value={tune.strength} max={1} onChange={(strength) => set({ strength }, false)} help="How far each note moves to where it should be" />
          {/* Squared, so there is room to aim at the fast end where it matters most. */}
          <Dial name="Speed" low="Snaps" high="Glides" value={Math.sqrt(tune.speed / 0.3)} max={1} onChange={(v) => set({ speed: Math.round(v * v * 300) / 1000 }, false)} help="How quickly slides and wandering are pulled in" />
          <Dial name="Humanize" low="Steady" high="Loose" value={tune.humanize} max={1} onChange={(humanize) => set({ humanize }, false)} help="How much natural movement stays inside a held note" />
          <Dial name="Vibrato" low="None" high="Double" value={tune.vibrato} max={2} onChange={(vibrato) => set({ vibrato }, false)} help="The middle is just as you sang it" />
          <Dial name="Voice size" low="Bigger" high="Smaller" value={tune.formant} min={-6} max={6} step={0.25} onChange={(formant) => set({ formant }, false)} help="Makes the voice sound larger and darker, or smaller and brighter. The notes stay where they are" />
        </div>
      )}
      {edited && <p className="tune-note">You changed single notes by hand. They stay changed whatever you set here.</p>}
    </div>
  )
}

function Dial({ name, low, high, value, min = 0, max, step = 0.01, help, onChange }: { name: string; low: string; high: string; value: number; min?: number; max: number; step?: number; help: string; onChange: (v: number) => void }) {
  return (
    <label title={help}>
      <span className="dial-name">{name}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} />
      <span className="dial-ends"><span>{low}</span><span>{high}</span></span>
    </label>
  )
}

const GROUPS: [string, [VoicePart, string][]][] = [
  ['Doubles', [['double-left', 'Left'], ['double-right', 'Right']]],
  ['Above you', [['third-up', 'Third'], ['fifth-up', 'Fifth'], ['octave-up', 'Octave']]],
  ['Below you', [['third-down', 'Third'], ['fifth-down', 'Fifth'], ['octave-down', 'Octave']]]
]

/** Doubles and harmonies made from a lead vocal. */
export function VoiceControls({ project, lane, edit }: { project: Project; lane: Lane; edit: Edit }) {
  const have = new Set(voicesOf(project, lane.id).map((l) => l.follows!.part))
  const full = have.size >= MAX_VOICES || project.lanes.length >= MAX_LANES
  return (
    <div className="tune voices">
      <div className="tune-row">
        <span className="tune-label">Sing with yourself</span>
        {GROUPS.map(([name, parts]) => (
          <span key={name} className="voice-group">
            <span>{name}</span>
            <span className="pitch-picks" role="group" aria-label={name}>
              {parts.map(([part, label]) => (
                <button
                  key={part} className={have.has(part) ? 'on' : ''} aria-pressed={have.has(part)} aria-label={PARTS[part].label} disabled={!have.has(part) && full}
                  title={!have.has(part) && full ? `Up to ${MAX_VOICES} at once` : undefined}
                  onClick={() => edit((p) => (have.has(part) ? removeVoice(p, lane.id, part) : addVoice(p, lane.id, part)))}
                >{label}</button>
              ))}
            </span>
          </span>
        ))}
      </div>
      <p className="tune-note">Made from your own recording, not by AI. Each gets its own track, follows your takes and tuning, and is in your exports. Harmonies keep to {parseKey(project.key).name}.</p>
    </div>
  )
}
