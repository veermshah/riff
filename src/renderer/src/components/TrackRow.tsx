import type { Instrument, Note, Track } from '@shared/song'
import { instrumentGroups, isDrumKit } from '@shared/instruments'
import { colorFor } from '../lib/colors'
import { usePlayStep, type Player } from '../hooks/usePlayer'
import { CloseIcon, LockIcon, PlayIcon, UnlockIcon } from './Icons'
import { PartChange } from './PartChange'
import { PianoRoll } from './PianoRoll'

interface Props {
  track: Track
  bars: number
  player: Player
  selected: boolean
  soloed: boolean
  onSelect: () => void
  onUpdate: (patch: Partial<Track>, record?: boolean) => void
  onDelete: () => void
  onSolo: () => void
  onPreview: (note: Note) => void
  /** Play a short phrase on an instrument so it can be heard. */
  onAudition?: (instrument: Instrument) => void
}

const GROUPS = instrumentGroups()

export function TrackRow({ track, bars, player, selected, soloed, onSelect, onUpdate, onDelete, onSolo, onPreview, onAudition }: Props) {
  const playStep = usePlayStep(player.engine, player.sectionPosition)

  const pick = (instrument: Instrument) => {
    // Drum hits and pitched notes don't translate, so switching between them starts the part empty.
    const keep = isDrumKit(instrument) === isDrumKit(track.instrument)
    onUpdate({ instrument, notes: keep ? track.notes : [] })
    onAudition?.(instrument)
  }

  return (
    <div className={`track${selected ? ' selected' : ''}${track.muted ? ' muted' : ''}`}>
      <div className="track-head" onClick={onSelect}>
        <span className="swatch" style={{ background: colorFor(track.instrument) }} />
        <input
          className="track-name"
          value={track.name}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onUpdate({ name: e.target.value }, false)}
        />
        <select
          className="instrument-picker"
          value={track.instrument}
          title="Instrument"
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => pick(e.target.value as Instrument)}
        >
          {GROUPS.map((g) => (
            <optgroup key={g.category} label={g.category}>
              {g.items.map((d) => (
                <option key={d.id} value={d.id} title={d.about}>{d.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
        {onAudition && (
          <button
            className="icon audition"
            title="Hear this instrument"
            onClick={(e) => {
              e.stopPropagation()
              onAudition(track.instrument)
            }}
            aria-label="Hear this instrument"
          >
            <PlayIcon />
          </button>
        )}
        <div className="track-buttons" onClick={(e) => e.stopPropagation()}>
          <button
            className={`toggle lock${track.locked ? ' on' : ''}`}
            title={track.locked ? 'Locked: the AI keeps this part exactly as is' : 'Lock so the AI never changes this part'}
            onClick={() => onUpdate({ locked: !track.locked })}
          >
            {track.locked ? <LockIcon /> : <UnlockIcon />}
          </button>
          <button className={`toggle${track.muted ? ' on' : ''}`} title="Mute" onClick={() => onUpdate({ muted: !track.muted })}>M</button>
          <button className={`toggle solo${soloed ? ' on' : ''}`} title="Solo" onClick={onSolo}>S</button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={track.volume}
            title={`Volume ${Math.round(track.volume * 100)}%`}
            onChange={(e) => onUpdate({ volume: parseFloat(e.target.value) }, false)}
          />
          <button className="icon" title="Delete track" aria-label="Delete track" onClick={onDelete}><CloseIcon /></button>
        </div>
      </div>
      {selected ? (
        <>
          <PartChange part={track} />
          <PianoRoll
            track={track}
            bars={bars}
            playStep={playStep}
            onChange={(notes) => onUpdate({ notes })}
            onPreview={onPreview}
          />
        </>
      ) : (
        <div onClick={onSelect}>
          <PianoRoll track={track} bars={bars} playStep={playStep} compact />
        </div>
      )}
    </div>
  )
}
