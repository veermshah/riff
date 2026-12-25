import { useMemo, useRef } from 'react'
import { applyLoop, loopOf, MAX_PARTS, type Project } from '@shared/project'
import { newId, type Song, type Track } from '@shared/song'
import type { Edit } from '../hooks/useProject'
import type { Player } from '../hooks/usePlayer'
import { SectionBar } from './SectionBar'
import { SongStrip, useBarWidth } from './SongStrip'
import { TrackRow } from './TrackRow'

interface Props {
  project: Project
  player: Player
  edit: Edit
  selected: string | null
  onSelect: (id: string | null) => void
  /** Set while there is nothing to change by hand and a prompt would fill the section. */
  onWriteSection: (() => void) | null
}

export const newPart = (name: string, locked = false): Track => ({
  id: newId(), name, instrument: 'studio-piano', volume: 0.8, muted: false, locked, notes: []
})

/** The notes of one section, instrument by instrument, under a map of the whole song. */
export function ArrangeTab({ project, player, edit, selected, onSelect, onWriteSection }: Props) {
  const { section } = player
  const loop = useMemo(() => loopOf(project, section.id), [project, section.id])
  const scroller = useRef<HTMLDivElement>(null)
  const barW = useBarWidth(scroller, project, player)

  const change = (fn: (s: Song) => Song, record = true) => edit((p) => applyLoop(p, section.id, fn(loopOf(p, section.id))), record)
  const update = (id: string, patch: Partial<Track>, record = true) =>
    change((s) => ({ ...s, tracks: s.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }), record)

  const empty = loop.tracks.every((t) => !t.notes.length)

  return (
    <>
      <div className="strip-scroll" ref={scroller}>
        <SongStrip project={project} player={player} barW={barW} edit={edit} />
      </div>
      <SectionBar project={project} player={player} edit={edit} />
      <div className="sheet">
        <main className="arrange">
          {empty && onWriteSection && (
            <div className="empty-section">
              <span>“{section.name}” has no notes yet.</span>
              <button className="primary" onClick={onWriteSection}>Write it for me</button>
            </div>
          )}
          {loop.tracks.map((t) => (
            <TrackRow
              key={t.id}
              track={t}
              bars={loop.bars}
              player={player}
              selected={selected === t.id}
              soloed={player.solo.has(t.id)}
              onSelect={() => onSelect(selected === t.id ? null : t.id)}
              onUpdate={(patch, record) => update(t.id, patch, record)}
              onDelete={() => change((s) => ({ ...s, tracks: s.tracks.filter((x) => x.id !== t.id) }))}
              onSolo={() => player.toggleSolo(t.id)}
              onPreview={(n) => void player.engine?.preview(t.id, n)}
              onAudition={(id) => void player.engine?.audition(id)}
            />
          ))}
          <button
            className="add-track"
            disabled={loop.tracks.length >= MAX_PARTS}
            title={loop.tracks.length >= MAX_PARTS ? `A song can have ${MAX_PARTS} instruments. Delete one to add another.` : undefined}
            onClick={() => {
              const t = newPart(`Track ${loop.tracks.length + 1}`)
              change((s) => ({ ...s, tracks: [...s.tracks, t] }))
              onSelect(t.id)
            }}
          >
            Add a track
          </button>
        </main>
      </div>
    </>
  )
}
