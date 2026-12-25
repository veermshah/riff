import { find, MAX_VERSIONS, type Project, type Section } from './project'
import { cleanNotes, STEPS_PER_BAR, type Note } from './song'

// Other versions of what an instrument plays, kept when an AI rewrites it, so
// the musician can flip between them. The one that is heard lives in the
// sections like any other notes, and edits to it stay with it.

/** What a part plays now, section by section. */
const playedBy = (p: Project, part: string): Record<string, Note[]> => Object.fromEntries(p.sections.flatMap((s) => (s.notes[part]?.length ? [[s.id, s.notes[part]]] : [])))

/** After a rewrite: keep what `was` there as an earlier version of the part. */
export function keepVersion(was: Project, now: Project, part: string): Project {
  const before = was.versions?.[part]
  const list = [...(before?.list ?? [])]
  const old = { notes: playedBy(was, part) }
  if (before) list[before.playing] = old
  else list.push(old)
  list.push({ notes: playedBy(now, part) })
  // The oldest goes first, but never one the musician could be going back to right now.
  while (list.length > MAX_VERSIONS) list.shift()
  return { ...now, versions: { ...now.versions, [part]: { playing: list.length - 1, list } } }
}

/** Put another version of a part into the song. */
export function showVersion(p: Project, part: string, index: number): Project {
  const v = p.versions?.[part]
  const info = find(p.parts, part)
  if (!v || !info || index === v.playing || !v.list[index]) return p
  const list = v.list.map((x, i) => (i === v.playing ? { notes: playedBy(p, part) } : x))
  const sections = p.sections.map((s): Section => {
    const { [part]: _now, ...notes } = s.notes
    const next = cleanNotes(list[index].notes[s.id], info.instrument, s.bars * STEPS_PER_BAR)
    return { ...s, notes: next.length ? { ...notes, [part]: next } : notes }
  })
  return { ...p, sections, versions: { ...p.versions, [part]: { playing: index, list } } }
}
