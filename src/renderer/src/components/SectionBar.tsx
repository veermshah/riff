import { hasRoom, moveSlot, removeSlot, repeatSlot, splitSlot, updateSection, MAX_BARS, type Project } from '@shared/project'
import type { Edit } from '../hooks/useProject'
import type { Player } from '../hooks/usePlayer'
import { CloseIcon, LeftIcon, RightIcon } from './Icons'
import { AddSection, FULL } from './SongStrip'

interface Props {
  project: Project
  player: Player
  edit: Edit
}

/** Name, length and place of the selected section. */
export function SectionBar({ project, player, edit }: Props) {
  const { slot, section } = player
  const index = project.slots.findIndex((s) => s.id === slot.slot.id)
  const times = project.slots.filter((s) => s.section === section.id).length
  const bars = (n: number) => edit((p) => updateSection(p, section.id, { bars: n }))
  const longer = section.bars >= 4 ? Math.min(MAX_BARS, section.bars + 4) : section.bars + 1
  const canGrow = hasRoom(project, (longer - section.bars) * times)
  const canRepeat = hasRoom(project, section.bars)

  return (
    <div className="section-bar">
      <input
        className="section-name"
        value={section.name}
        aria-label="Section name"
        spellCheck={false}
        onChange={(e) => edit((p) => updateSection(p, section.id, { name: e.target.value.slice(0, 40) }), false)}
        onBlur={() => { if (!section.name.trim()) edit((p) => updateSection(p, section.id, { name: 'Section' }), false) }}
      />
      <div className="stepper">
        <button onClick={() => bars(section.bars > 4 ? section.bars - 4 : section.bars - 1)} disabled={section.bars <= 1} title="Shorter" aria-label="Shorter">−</button>
        <span className="count"><b>{section.bars}</b> {section.bars === 1 ? 'bar' : 'bars'}</span>
        <button onClick={() => bars(longer)} disabled={section.bars >= MAX_BARS || !canGrow} title={canGrow ? 'Longer' : FULL} aria-label="Longer">+</button>
      </div>
      <button onClick={() => edit((p) => repeatSlot(p, slot.slot.id))} disabled={!canRepeat} title={canRepeat ? 'Play this section again right after this one' : FULL}>Repeat</button>
      {times > 1 && (
        <button onClick={() => edit((p) => splitSlot(p, slot.slot.id))} title={`This section plays ${times} times and changes everywhere. Give this one its own copy.`}>
          Make unique
        </button>
      )}
      <span className="spacer" />
      {project.slots.length > 1 && (
        <>
          <button className="icon" disabled={index === 0} onClick={() => edit((p) => moveSlot(p, slot.slot.id, index - 1))} title="Move earlier" aria-label="Move section earlier"><LeftIcon /></button>
          <button className="icon" disabled={index === project.slots.length - 1} onClick={() => edit((p) => moveSlot(p, slot.slot.id, index + 1))} title="Move later" aria-label="Move section later"><RightIcon /></button>
          <button className="icon" onClick={() => edit((p) => removeSlot(p, slot.slot.id))} title="Remove from the song" aria-label="Remove section"><CloseIcon /></button>
        </>
      )}
      <AddSection project={project} player={player} edit={edit} />
    </div>
  )
}
