import { paperFacts, sungLanes, type Facts, type Sound } from '@shared/feedback'
import { stepSeconds, type Lane, type Project } from '@shared/project'
import type { VoiceNote } from '@shared/vocals/notes'
import { fromBuffer, type StoredAudio } from './audio'
import { audioJob, cancelled, type Control } from './audioJobs'
import { listen } from './ears'
import { heardIn, renderMix } from './render'
import { measureTake } from './vocals'
import { keepCheck, keptCheck } from '../hooks/useMixCheck'

const handed = (a: StoredAudio | null) => a?.channels.map((c) => c.buffer) ?? []

/** The notes of a lane as they were sung, before tuning, placed along the song. Null when nothing was tuned. */
async function rawNotes(p: Project, lane: Lane): Promise<VoiceNote[] | null> {
  const tuned = lane.takes.filter((t) => t.kind === 'recorded' && t.tune.on && lane.clips.some((c) => c.take === t.id))
  if (!tuned.length) return null
  const step = stepSeconds(p.bpm)
  const out: VoiceNote[] = []
  for (const t of tuned) {
    // The original may be on another computer.
    const sung = await measureTake(t.id).catch(() => null)
    if (!sung) return null
    for (const c of lane.clips.filter((c) => c.take === t.id)) {
      const by = c.start * step - c.offset
      out.push(...sung.singing.notes.filter((n) => n.to > c.offset && n.from < c.offset + c.length).map((n) => ({ ...n, from: n.from + by, to: n.to + by })))
    }
  }
  return out
}

/** Render the song a few ways and measure it. Everything slow happens in renders and in workers, so the page stays quick. */
export async function measureSong(p: Project, takes: ReadonlyMap<string, AudioBuffer>, { signal, onProgress = () => {} }: Control): Promise<Facts> {
  const facts = paperFacts(p)
  const { parts, lanes } = heardIn(p)
  const voices = lanes.filter((l) => l.kind === 'vocal')
  const band = [...parts, ...lanes.filter((l) => l.kind === 'music')]
  if (!voices.length && !band.length) return facts
  const check = () => { if (signal?.aborted) throw cancelled() }

  const all: VoiceNote[] = []
  for (const lane of sungLanes(p)) {
    const mine = [...new Set(lane.clips.map((c) => c.take))].flatMap((id): [string, Sound][] => {
      const b = takes.get(id)
      return b ? [[id, fromBuffer(b)]] : []
    })
    const raw = await rawNotes(p, lane)
    check()
    const { facts: f, notes } = await listen('singing', { project: p, lane, takes: mine, raw }, mine.flatMap(([, s]) => handed(s)))
    check()
    if (f) facts.singing.push(f)
    all.push(...notes)
  }
  if (all.length) facts.shape.firstVoice = Math.min(...all.map((n) => n.from))
  onProgress(0.2)

  const apart = async (list: { id: string }[], from: number, share: number) => (list.length
    ? renderMix(p, takes, { only: list.map((x) => x.id), signal, onProgress: (d) => onProgress(from + d * share) }) : null)
  const voice = await apart(voices, 0.2, 0.15)
  const music = await apart(band, 0.35, 0.4)
  const { facts: levels, monoLoss, mix } = await listen('levels', { project: p, voice, band: music }, [...handed(voice), ...handed(music)])
  check()
  Object.assign(facts, levels)

  let report = keptCheck(p)?.report
  if (!report) {
    const { sampleRate, channels } = mix
    const done = await audioJob('finish', { channels, from: sampleRate, to: sampleRate, settings: p.master }, true, { signal, onProgress: (d) => onProgress(0.75 + d * 0.25) })
    report = done.report!
    keepCheck({ song: p, report })
  }
  facts.mix = { report, monoLoss }
  return facts
}
