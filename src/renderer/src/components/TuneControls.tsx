import type { Project, Take } from '@shared/project'
import { flatten } from '@shared/project'
import type { TuneSettings } from '@shared/song'
import { vocalMelody } from '@shared/vocals/tune'

interface Props {
  project: Project
  take: Take
  busy: boolean
  onTune: (t: TuneSettings) => void
}

export function TuneControls({ project, take, onTune }: Props) {
  const { tune } = take
  const hasMelody = vocalMelody(flatten(project)).length > 0
  const set = (patch: Partial<TuneSettings>) => onTune({ ...tune, ...patch })
  return (
    <div className="vocal-settings">
      <label className="check"><input type="checkbox" checked={tune.on} onChange={(e) => set({ on: e.target.checked })} /> Autotune</label>
      <label className="field" title="How far each note is pulled onto the right pitch">
        Strength
        <input type="range" min={0} max={1} step={0.05} value={tune.strength} disabled={!tune.on} onChange={(e) => set({ strength: +e.target.value })} />
      </label>
      <label className="field" title="Left: hard, robotic snap. Right: smooth and natural.">
        Robotic
        <input type="range" min={0} max={0.25} step={0.01} value={tune.speed} disabled={!tune.on} onChange={(e) => set({ speed: +e.target.value })} />
        Natural
      </label>
      <label className="check" title={hasMelody ? 'Pull to the notes of the Vocal track' : 'Add a Vocal track to follow its melody'}>
        <input type="checkbox" checked={tune.followMelody && hasMelody} disabled={!tune.on || !hasMelody} onChange={(e) => set({ followMelody: e.target.checked })} />
        Follow the Vocal melody
      </label>
    </div>
  )
}
