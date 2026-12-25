import { useEffect, useRef, useState, type RefObject } from 'react'
import { addSection, hasRoom, moveSlot, newSection, nextName, type Project, type SectionKind } from '@shared/project'
import { STEPS_PER_BAR } from '@shared/song'
import type { Edit } from '../hooks/useProject'
import type { Player } from '../hooks/usePlayer'
import { Popover } from './Popover'

/** Pixels per bar: the song fills the width, unless its shortest section would get too small to grab. */
export function useBarWidth(ref: RefObject<HTMLElement | null>, project: Project, player: Player, zoom = 1): number {
  const [width, setWidth] = useState(900)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  const shortest = Math.min(...project.sections.map((s) => s.bars))
  return Math.max(width / (player.total / STEPS_PER_BAR), 46 / shortest) * zoom
}

/** A line that follows the music across a timeline, and waits where it will start. */
export function Playhead({ player, barW }: { player: Player; barW: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const { engine, position, cursor } = player
  useEffect(() => {
    const place = () => {
      const el = ref.current
      if (!el) return
      const at = position()
      el.classList.toggle('waiting', at < 0)
      el.style.transform = `translateX(${((at < 0 ? cursor : at) / STEPS_PER_BAR) * barW}px)`
    }
    place()
    return engine?.onFrame(place)
  }, [engine, position, cursor, barW])
  return <div ref={ref} className="playhead waiting" aria-hidden="true" />
}

const NEW: { name: string; kind: SectionKind; bars: number }[] = [
  { name: 'Intro', kind: 'intro', bars: 4 },
  { name: 'Verse', kind: 'verse', bars: 8 },
  { name: 'Pre-Chorus', kind: 'pre-chorus', bars: 4 },
  { name: 'Chorus', kind: 'chorus', bars: 8 },
  { name: 'Bridge', kind: 'bridge', bars: 8 },
  { name: 'Break', kind: 'break', bars: 4 },
  { name: 'Outro', kind: 'outro', bars: 4 }
]

interface Props {
  project: Project
  player: Player
  barW: number
  edit: Edit
}

/** The whole song as a row of sections. Click one to work on it (or jump there), drag to reorder. */
export function SongStrip({ project, player, barW, edit, playhead = true }: Props & { playhead?: boolean }) {
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<number | null>(null)

  const drop = () => {
    if (dragging && over !== null) {
      const from = project.slots.findIndex((s) => s.id === dragging)
      edit((p) => moveSlot(p, dragging, over > from ? over - 1 : over))
    }
    setDragging(null)
    setOver(null)
  }

  return (
    <div className="strip" role="listbox" aria-label="Song sections" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      {player.placed.map(({ slot, section }, i) => (
        <button
          key={slot.id}
          role="option"
          aria-selected={slot.id === player.slot.slot.id}
          className={`block ${section.kind}${slot.id === player.slot.slot.id ? ' on' : ''}${section.id === player.section.id ? ' same' : ''}${over === i ? ' drop' : ''}${over === i + 1 && i === player.placed.length - 1 ? ' drop-after' : ''}`}
          style={{ width: section.bars * barW }}
          title={`${section.name}, ${section.bars} ${section.bars === 1 ? 'bar' : 'bars'}. Drag to move.`}
          draggable={!player.locked}
          disabled={player.locked}
          onClick={() => player.select(slot.id)}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move'
            setDragging(slot.id)
          }}
          onDragEnd={() => { setDragging(null); setOver(null) }}
          onDragOver={(e) => {
            if (!dragging) return
            const box = e.currentTarget.getBoundingClientRect()
            setOver(e.clientX > box.left + box.width / 2 ? i + 1 : i)
          }}
        >
          <span>{section.name}</span>
        </button>
      ))}
      {playhead && <Playhead player={player} barW={barW} />}
    </div>
  )
}

export const FULL = 'Songs can be up to 10 minutes long, and this one is full.'

/** Adds a section after the selected one. */
export function AddSection({ project, player, edit }: Omit<Props, 'barW'>) {
  return (
    <Popover label="Add section" align="right" title="Add a section after this one">
      {(close) => (
        <div className="menu short">
          {NEW.map(({ name, bars }) => (
            <button
              key={name}
              disabled={!hasRoom(project, bars)}
              title={hasRoom(project, bars) ? undefined : FULL}
              onClick={() => {
                close()
                const taken = project.sections.map((s) => s.name)
                const section = newSection(taken.some((n) => n.toLowerCase() === name.toLowerCase()) ? nextName(name, taken) : name, bars)
                const at = project.slots.findIndex((s) => s.id === player.slot.slot.id) + 1
                edit((p) => {
                  const next = addSection(p, section, at)
                  // Select it once it is on the timeline.
                  queueMicrotask(() => player.select(next.slots[at].id))
                  return next
                })
              }}
            >
              <strong>{name}</strong>
            </button>
          ))}
        </div>
      )}
    </Popover>
  )
}
