// Tracks of doubles and harmonies. Each follows a lead vocal track: the same
// clips of the same takes, only made into another part (vocals/voices.ts).

import { MAX_LANES, newLane, type Clip, type Lane, type Project, type Take } from './project'
import { DEFAULT_TUNE } from './song'
import { PARTS, type VoicePart } from './vocals/parts'

export const voicesOf = (p: Project, lead: string): Lane[] => p.lanes.filter((l) => l.follows?.lane === lead)

/** Whether a lane has singing of your own that voices can be made from. */
export const canLead = (l: Lane) => l.kind === 'vocal' && !l.follows && l.clips.some((c) => l.takes.some((t) => t.id === c.take && t.kind === 'recorded'))

/** Add a voice to a lead vocal, right under it. */
export function addVoice(p: Project, lead: string, part: VoicePart): Project {
  const at = p.lanes.findIndex((l) => l.id === lead)
  if (at < 0 || p.lanes.length >= MAX_LANES || voicesOf(p, lead).some((l) => l.follows!.part === part)) return p
  const info = PARTS[part]
  const lane: Lane = { ...newLane(info.label, 'vocal'), volume: info.volume, mix: { pan: info.pan }, follows: { lane: lead, part } }
  const after = at + 1 + voicesOf(p, lead).length
  return syncVoices({ ...p, lanes: [...p.lanes.slice(0, after), lane, ...p.lanes.slice(after)] })
}

export const removeVoice = (p: Project, lead: string, part: VoicePart): Project =>
  ({ ...p, lanes: p.lanes.filter((l) => !(l.follows?.lane === lead && l.follows.part === part)) })

/** Bring every following track in line with its lead. Returns the same song when nothing is out of line. */
export function syncVoices(p: Project): Project {
  let changed = false
  const lanes = p.lanes.map((lane) => {
    const f = lane.follows
    const lead = f && p.lanes.find((l) => l.id === f.lane)
    if (!lead || lead.follows) return lane
    const heard = new Set(lead.clips.map((c) => c.take))
    const own = new Map<string, Take>()
    for (const t of lead.takes) {
      if (t.kind !== 'recorded' || !heard.has(t.id)) continue
      const old = lane.takes.find((x) => x.from?.take === t.id && x.from.part === f.part)
      own.set(t.id, {
        id: old?.id ?? `${t.id}-${f.part}`, name: t.name, kind: 'derived', start: t.start, duration: t.duration, ...(t.places ? { places: t.places } : {}),
        tune: old?.tune ?? { ...DEFAULT_TUNE, on: false }, from: { take: t.id, part: f.part }
      })
    }
    const takes = [...own.values()]
    const clips: Clip[] = lead.clips.filter((c) => own.has(c.take)).map((c) => ({ id: `${c.id}-${f.part}`, take: own.get(c.take)!.id, start: c.start, offset: c.offset, length: c.length }))
    const shape = (l: { takes: Take[]; clips: Clip[] }) => JSON.stringify([l.takes.map((t) => [t.id, t.name, t.start, t.duration, t.places]), l.clips.map((c) => [c.take, c.start, c.offset, c.length])])
    if (shape(lane) === shape({ takes, clips })) return lane
    changed = true
    return { ...lane, takes, clips }
  })
  return changed ? { ...p, lanes } : p
}
