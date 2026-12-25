import { useEffect, useRef } from 'react'
import { applyLoop, loopOf, MAX_PARTS, type Project } from '@shared/project'
import { normalizeSong, type Note } from '@shared/song'
import { newPart } from '../components/ArrangeTab'
import type { Edit } from './useProject'
import type { Player } from './usePlayer'

interface Args {
  open: boolean
  project: Project
  player: Player
  edit: Edit
  selected: string | null
  onSelect: (id: string) => void
}

/** Playing instruments from the computer keyboard into the selected section. */
export function useKeys({ open, project, player, edit, selected, onSelect }: Args) {
  const loop = loopOf(project, player.section.id)
  const target = loop.tracks.find((t) => t.id === selected) ?? null

  // The keyboard always needs an instrument to play: keep the last one if the
  // selection is cleared, otherwise make one.
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (!open) return
    const has = (id: string | null) => !!id && project.parts.some((t) => t.id === id)
    if (has(selected)) last.current = selected
    else if (has(last.current)) onSelect(last.current!)
    else if (project.parts.length >= MAX_PARTS) onSelect(project.parts[0].id)
    else {
      const { notes: _none, ...t } = newPart('My Part', true)
      edit((p) => ({ ...p, parts: [t, ...p.parts] }))
      onSelect(t.id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selected])

  const change = (id: string, fn: (notes: Note[]) => Note[], locked?: boolean) => edit((p) => {
    const s = loopOf(p, player.section.id)
    return applyLoop(p, player.section.id, normalizeSong({ ...s, tracks: s.tracks.map((t) => (t.id === id ? { ...t, locked: locked ?? t.locked, notes: fn(t.notes) } : t)) }))
  })

  return {
    loop,
    target,
    record: (id: string, notes: Note[]) => change(id, (old) => [...old.filter((n) => !notes.some((m) => m.pitch === n.pitch && m.start === n.start)), ...notes], true),
    clear: (id: string) => change(id, () => [])
  }
}
