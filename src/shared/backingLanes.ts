import type { AiSource } from './backing'
import { hearTake, layout, newLane, placesOf, relayout, stepSeconds, totalSteps, type Lane, type Project, type Take } from './project'

// Where generated music goes in the song: versions are takes on one music
// lane, so they are compared, mixed and cut together like any recording.

export const LANE_NAME = 'AI backing'
/** Music added where a track stopped before the song did. */
export const ENDING = 'Ending'

/** Audio kept either side of a section that was made again, so the joins blend. Shorter than the shortest step. */
export const MARGIN = 0.04

type Range = [from: number, to: number]

const isPiece = (s?: AiSource) => s?.task === 'redo' || s?.task === 'extend'

/** The track with the generated band, if there is one. */
export const bandLane = (p: Project): Lane | undefined =>
  p.lanes.filter((l) => l.kind === 'music' && l.takes.some((t) => t.source && !t.source.part)).at(-1)

/**
 * The stretches of the song a take is for, wherever its sections are now. A
 * part that was made again has a sliver either side for the joins, which
 * doesn't count and may even have ended up somewhere else.
 */
function stretchesOf(take: Take, bpm: number): Range[] {
  const stepSec = stepSeconds(bpm)
  const all = placesOf(take).map((x): Range => [x.start, x.start + x.length / stepSec])
  if (!isPiece(take.source)) return all
  const whole = all.map(([a, b]): Range => [Math.max(0, Math.ceil(a - 1e-3)), Math.floor(b + 1e-3)]).filter(([a, b]) => b > a)
  return whole.length ? whole : all
}

/** From the first to the last step a take covers. */
const reachOf = (take: Take, bpm: number): Range => {
  const all = stretchesOf(take, bpm)
  return [Math.min(...all.map((x) => x[0])), Math.max(...all.map((x) => x[1]))]
}

const hear = (lane: Lane, take: Take, bpm: number): Lane =>
  stretchesOf(take, bpm).reduce((l, [from, to]) => hearTake(l, take.id, from, to, stepSeconds(bpm)), lane)

/** Add a version to a lane and, if wanted, make it the one you hear. The song's own instruments make way for a new band. */
export function addVersion(p: Project, take: Take, opts: { lane: Lane; hear: boolean }): Project {
  const existing = p.lanes.find((l) => l.id === opts.lane.id)
  const lane = existing ?? opts.lane
  const added = { ...lane, takes: [...lane.takes, take] }
  const filled = opts.hear ? hear(added, take, p.bpm) : added
  return {
    ...p,
    bandMuted: p.bandMuted || (opts.hear && !take.source?.part && !isPiece(take.source)),
    lanes: existing ? p.lanes.map((l) => (l === existing ? filled : l)) : [...p.lanes, filled]
  }
}

/** A take made for the song as it was then, moved along with any sections that have moved since. */
export const settle = (take: Take, then: Project, now: Project): Take =>
  relayout({ ...then, lanes: [{ ...newLane('', 'music'), takes: [take] }] }, { sections: now.sections, slots: now.slots }).lanes[0].takes[0]

/** Hear a version over everything it covers. */
export const hearVersion = (p: Project, laneId: string, takeId: string): Project => ({
  ...p,
  lanes: p.lanes.map((l) => {
    const take = l.id === laneId && l.takes.find((t) => t.id === takeId)
    return take ? hear(l, take, p.bpm) : l
  })
})

export interface VersionGroup {
  label: string
  range: Range
  /** Covers the whole song rather than one part of it. */
  whole: boolean
  versions: { take: Take; name: string; heard: boolean }[]
}

/** Versions of the same stretch of the song, side by side: the whole song first. */
export function versionsOf(p: Project, lane: Lane): VersionGroup[] {
  const groups: VersionGroup[] = []
  const stepSec = stepSeconds(p.bpm)
  const heardAt = (step: number) => lane.clips.find((c) => step >= c.start && step < c.start + c.length / stepSec)?.take
  for (const take of lane.takes) {
    const whole = !isPiece(take.source)
    const range = reachOf(take, p.bpm)
    let group = groups.find((g) => (whole ? g.whole : !g.whole && Math.abs(g.range[0] - range[0]) < 1 && Math.abs(g.range[1] - range[1]) < 1))
    if (!group) {
      group = { label: whole ? 'Whole song' : take.source?.task === 'extend' ? ENDING : nameOf(p, range), range, whole, versions: [] }
      groups.push(group)
    }
    const heard = whole
      ? lane.clips.filter((c) => c.take === take.id).reduce((s, c) => s + c.length, 0)
      : +(heardAt((range[0] + range[1]) / 2) === take.id)
    group.versions.push({ take, name: `${group.versions.length + 1}`, heard: heard > 0 })
  }
  for (const g of groups) if (g.whole) onlyTheMain(g, lane)
  return groups.sort((a, b) => +b.whole - +a.whole)
}

/** With pieces of several versions in the song, the one you hear most is the one that is on. */
function onlyTheMain(group: VersionGroup, lane: Lane) {
  const seconds = (id: string) => lane.clips.filter((c) => c.take === id).reduce((s, c) => s + c.length, 0)
  const most = Math.max(...group.versions.map((v) => seconds(v.take.id)))
  for (const v of group.versions) v.heard = most > 0 && seconds(v.take.id) === most
}

/** "Chorus", or "Bars 5 to 8" when it isn't exactly a section. */
export function nameOf(p: Project, [from, to]: Range): string {
  const spot = layout(p).find((l) => Math.abs(l.from - from) < 1 && Math.abs(l.to - to) < 1)
  if (spot) return spot.section.name
  const first = Math.floor(from / 16 + 1e-3) + 1
  const last = Math.max(first, Math.ceil(to / 16 - 1e-3))
  return first === last ? `Bar ${first}` : `Bars ${first} to ${last}`
}

/** Hear the whole-song version again where a part was made again. */
export function hearBefore(p: Project, laneId: string, group: VersionGroup): Project {
  const lane = p.lanes.find((l) => l.id === laneId)
  const main = lane && versionsOf(p, lane).find((g) => g.whole)?.versions.find((v) => v.heard)?.take
  if (!lane || !main) return p
  return { ...p, lanes: p.lanes.map((l) => (l === lane ? hearTake(l, main.id, ...group.range, stepSeconds(p.bpm)) : l)) }
}

/** Seconds of the song at the end that the lane leaves empty. */
export function missingEnd(p: Project, lane: Lane): number {
  const stepSec = stepSeconds(p.bpm)
  const end = Math.max(0, ...lane.clips.map((c) => c.start + c.length / stepSec))
  return end ? Math.max(0, (totalSteps(p) - end) * stepSec) : 0
}

export interface Window {
  /** Steps of the song that are sent along, for context. */
  send: Range
  /** Steps to be made. */
  make: Range
  /** The same in seconds from the start of what is sent. */
  range: [number, number]
}

const CONTEXT = 20
/** ACE-Step paints between 3 and 90 seconds at a time. */
export const PIECE = { min: 3, max: 90 }

/** What to send so one stretch of the song can be made again to fit its surroundings. */
export function pieceWindow(p: Project, lane: Lane, make: Range): Window {
  const stepSec = stepSeconds(p.bpm)
  const end = Math.max(...lane.clips.map((c) => c.start + c.length / stepSec))
  const to = Math.min(make[1], make[0] + Math.floor((PIECE.max - 2 * MARGIN) / stepSec))
  const from = Math.max(0, make[0] - Math.round(CONTEXT / stepSec))
  const send: Range = [from, Math.max(Math.min(end, to + Math.round(CONTEXT / stepSec)), Math.min(end, make[0] + 1))]
  // The sent audio only reaches as far as there is music; the rest is new.
  return { send, make: [make[0], to], range: [Math.max(0, (make[0] - from) * stepSec - MARGIN), (to - from) * stepSec + MARGIN] }
}

/** The stretch to fill when the music stops before the song does. It starts a little before the end, to carry on from it. */
export function endRange(p: Project, lane: Lane): Range {
  const stepSec = stepSeconds(p.bpm)
  const end = Math.max(0, ...lane.clips.map((c) => c.start + c.length / stepSec))
  return [Math.max(0, Math.floor(end - 2 / stepSec)), totalSteps(p)]
}

export const laneFor = (name = LANE_NAME) => newLane(name, 'music')
