// Listening takes a while, so it happens here and the page stays quick.
import { laneSound, monoLoss, pitchOff, sectionFacts, singingFacts, singingIn, type SingingFacts, type Sound } from '@shared/feedback'
import { heardNotes } from '@shared/hum'
import type { Lane, Project } from '@shared/project'
import type { VoiceNote } from '@shared/vocals/notes'

export interface EarJobs {
  hum: [{ samples: Float32Array; sampleRate: number }, ReturnType<typeof heardNotes>]
  /** One vocal track as it is heard, and how far off the same notes were before tuning. */
  singing: [{ project: Project; lane: Lane; takes: [string, Sound][]; raw: VoiceNote[] | null }, { facts: SingingFacts | null; notes: VoiceNote[] }]
  /** The voice and the band apart; `mix` is both together again. */
  levels: [{ project: Project; voice: Sound | null; band: Sound | null }, { facts: ReturnType<typeof sectionFacts>; monoLoss: number; mix: Sound }]
}

/** The desk only adds its channels up, so the voice and the band rendered apart make the mix, for the price of one render. */
function together(voice: Sound | null, band: Sound | null): Sound {
  const [a, b] = band && voice && band.channels[0].length < voice.channels[0].length ? [voice, band] : [band ?? voice!, band ? voice : null]
  if (b) a.channels.forEach((x, c) => { const y = b.channels[c]; for (let i = 0; i < y.length; i++) x[i] += y[i] })
  return a
}

const RUN: { [K in keyof EarJobs]: (arg: EarJobs[K][0]) => EarJobs[K][1] } = {
  hum: ({ samples, sampleRate }) => heardNotes(samples, sampleRate),
  singing: ({ project, lane, takes, raw }) => {
    const sound = laneSound(project, lane, new Map(takes))
    const notes = sound ? singingIn(sound) : []
    const facts = singingFacts(project, lane, notes)
    if (facts && raw?.length) facts.pitch.raw = pitchOff(project, raw)
    return { facts, notes }
  },
  levels: ({ project, voice, band }) => ({
    facts: sectionFacts(project, voice, band), monoLoss: monoLoss([voice, band].filter((s) => s !== null)), mix: together(voice, band)
  })
}

self.onmessage = (e: MessageEvent<{ id: number; job: keyof EarJobs; arg: EarJobs[keyof EarJobs][0] }>) => {
  const { id, job, arg } = e.data
  const post = (m: unknown, hand: Transferable[] = []) => (self as unknown as Worker).postMessage(m, hand)
  try {
    const result = RUN[job](arg as never)
    post({ id, ok: true, result }, 'mix' in result ? result.mix.channels.map((c) => c.buffer) : [])
  } catch (err) {
    post({ id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
