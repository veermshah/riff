import { normalizeFeel, type Feel } from './feel'
import { instrumentDef, type InstrumentId } from './instruments'
import { normalizeMix, partMix, type ChannelMix } from './mixer'
import type { Part, Project } from './project'
import { clamp, num, type Note } from './song'
import { isMelodyPart } from './vocals/tune'

// A new song should sound finished before anybody touches a fader. Every
// instrument an AI adds starts from what a mixer would reach for first, given
// the job it does, plus whatever the style asks for. It all shows in Mix, where
// it can be changed or put back like any other setting.

export const JOBS = ['drums', 'bass', 'chords', 'pad', 'color', 'guide'] as const
/** guide: the melody the musician learns to sing. color: hooks, fills and answers. */
export type Job = (typeof JOBS)[number]

/** What a part does in the song: by what it plays when that is known, by its instrument otherwise. */
export function jobOf(part: { name: string; instrument: InstrumentId }, notes: Note[] = []): Job {
  const def = instrumentDef(part.instrument)
  if (def.role === 'drums' || def.role === 'bass') return def.role
  if (isMelodyPart(part)) return 'guide'
  if (notes.length >= 4) {
    const at = new Map<number, number>()
    for (const n of notes) at.set(n.start, (at.get(n.start) ?? 0) + 1)
    const chords = [...at.values()].filter((n) => n > 1).length / at.size
    const lengths = notes.map((n) => n.length).sort((a, b) => a - b)
    if (chords > 0.5 || lengths[lengths.length >> 1] >= 12) return lengths[lengths.length >> 1] >= 12 ? 'pad' : 'chords'
    if (def.category !== 'Guitar' && def.category !== 'Keys') return 'color'
  }
  if (/pad|choir|oohs|aahs/i.test(def.label) || (def.category === 'Strings' && /section|strings/i.test(def.label))) return 'pad'
  return ['Keys', 'Organ', 'Guitar'].includes(def.category) || /poly/i.test(def.label) ? 'chords' : 'color'
}

const START: Record<Job, Partial<ChannelMix>> = {
  drums: { comp: 0.32, drive: 0.12, reverb: 0.07 },
  // The low end stays in the middle and dry, and makes room for the kick.
  bass: { lowCut: 30, comp: 0.45, drive: 0.18, duck: 0.3 },
  chords: { lowCut: 110, comp: 0.15, reverb: 0.18, width: 0.15 },
  pad: { lowCut: 160, high: -1.5, reverb: 0.42, width: 0.4, duck: 0.22 },
  color: { lowCut: 170, reverb: 0.26, delay: 0.14 },
  guide: { lowCut: 120, reverb: 0.28 }
}

/** The most of an effect that still leaves a part able to do its job. */
const MOST: Partial<Record<Job, Partial<ChannelMix>>> = {
  drums: { reverb: 0.4, width: 0.25, tape: 0.5, delay: 0.1, duck: 0 },
  bass: { reverb: 0.12, width: 0.15, tape: 0.35, delay: 0 },
  guide: { drive: 0.4, tape: 0.4, duck: 0.2 }
}

/** What a style can ask of an instrument, in the words an AI is given. */
export const FINISH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pan', 'tone', 'dirt', 'width', 'tape', 'room', 'echo', 'pump', 'loose', 'late'],
  properties: {
    pan: { type: 'number', description: '-1 left to 1 right. Bass, drums and Vocal stay at 0; spread the others.' },
    tone: { type: 'number', description: '-1 muffled, as if through a wall, to 1 bright. 0 leaves it alone.' },
    dirt: { type: 'number', description: 'Saturation: 0 clean, 0.2 warm, 0.5 gritty, 1 fuzz.' },
    width: { type: 'number', description: 'Slow chorus to both sides, 0 to 1. Guitars, synths and pads.' },
    tape: { type: 'number', description: 'Worn tape: drifting pitch, dull top. 0 to 1.' },
    room: { type: 'number', description: 'Reverb, 0 dry and close to 1 far away.' },
    echo: { type: 'number', description: 'Echo in time with the song, 0 to 1.' },
    pump: { type: 'number', description: 'Steps back when the kick hits: 0 off, 0.3 makes room, 0.8 pumps.' },
    loose: { type: 'number', description: 'Timing and touch: 0 a machine, 0.3 a good player, 1 sloppy.' },
    late: { type: 'number', description: '-1 pushes ahead of the beat, 0 on it, 1 lays back behind it.' }
  }
} as const

export interface Wish extends Partial<Record<keyof (typeof FINISH_SCHEMA)['properties'], number>> {}

export function normalizeWish(raw: unknown): Wish {
  const r = (raw ?? {}) as Record<string, unknown>
  return Object.fromEntries(Object.keys(FINISH_SCHEMA.properties).flatMap((k) => {
    const v = num(r[k], NaN)
    return Number.isNaN(v) ? [] : [[k, clamp(v, ['pan', 'tone', 'late'].includes(k) ? -1 : 0, 1)]]
  }))
}

const round = (v: number) => Math.round(v * 100) / 100

/** Settings an instrument starts with. `seat` counts those that share a job, to seat them left and right. */
export function startingSound(part: { name: string; instrument: InstrumentId }, wish: Wish = {}, notes?: Note[], seat = 0): { mix?: Partial<ChannelMix>; feel?: Partial<Feel> } {
  const job = jobOf(part, notes)
  const mix: Partial<ChannelMix> = { ...START[job] }
  if (job === 'chords' || job === 'color') mix.pan = [-0.28, 0.32, -0.55, 0.55][(seat + (job === 'color' ? 1 : 0)) % 4]
  const take = (key: keyof ChannelMix, v: number | undefined) => { if (v !== undefined) mix[key] = v }
  take('pan', wish.pan)
  take('drive', wish.dirt)
  take('width', wish.width)
  take('tape', wish.tape)
  take('reverb', wish.room)
  take('delay', wish.echo)
  take('duck', wish.pump)
  const tone = wish.tone ?? 0
  if (tone > 0) mix.high = round((mix.high ?? 0) + tone * 5)
  // Down to about 2 kHz: the sound of a beat from the next room.
  if (tone < 0) mix.highCut = Math.round(12500 * 2 ** (2.65 * tone))
  if (job === 'bass' || job === 'drums' || job === 'guide') mix.pan = 0
  for (const [k, most] of Object.entries(MOST[job] ?? {}) as [keyof ChannelMix, number][]) if ((mix[k] ?? 0) > most) mix[k] = most
  const real = instrumentDef(part.instrument).kind !== 'synth' && !/808|house|electro|trap|pop kit/i.test(instrumentDef(part.instrument).label)
  const feel = job === 'guide' ? undefined : normalizeFeel({ loose: wish.loose ?? (real ? 0.25 : 0.06), late: wish.late ?? 0 })
  const plain = partMix({ instrument: part.instrument })
  const kept = Object.fromEntries(Object.entries(normalizeMix(mix) ?? {}).filter(([k, v]) => v !== plain[k as keyof ChannelMix]).map(([k, v]) => [k, round(v)]))
  return { ...(Object.keys(kept).length ? { mix: kept } : {}), ...(feel ? { feel } : {}) }
}

// ---------------------------------------------------------------------------
// Levels
// ---------------------------------------------------------------------------

/** How loud each job sits, in LUFS where it plays the most. The singer ends up on top, around -16. */
const LEVEL: Record<Job, number> = { drums: -20, bass: -21.5, guide: -21, color: -25, chords: -25.5, pad: -29 }
/** LUFS hardly counts what lies below 50 Hz, so an 808 is louder than it measures. */
const UNHEARD: Partial<Record<InstrumentId, number>> = { 'sub-808': -2.5 }

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0
const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-4))

/**
 * Set the levels of `which` instruments from how loud each one really is with
 * its fader all the way up. Differences that were chosen stay in part: what was
 * written louder than the rest still is, just not so much that it breaks the mix.
 */
export function balanced(p: Project, loud: ReadonlyMap<string, number>, which: readonly string[]): Project {
  const heard = p.parts.filter((x) => Number.isFinite(loud.get(x.id) ?? NaN))
  const all = (id: string) => Object.values(Object.fromEntries(p.sections.flatMap((s) => (s.notes[id] ? [[s.id, s.notes[id]]] : [])))).flat()
  const goal = new Map(heard.map((x) => [x.id, LEVEL[jobOf(x, all(x.id))] + (UNHEARD[x.instrument] ?? 0)]))
  const mine = heard.filter((x) => which.includes(x.id))
  const rest = heard.filter((x) => !which.includes(x.id) && !x.muted)
  // Newcomers join the level the others are at.
  const shift = rest.length ? median(rest.map((x) => loud.get(x.id)! + db(x.volume) - goal.get(x.id)!)) : 0
  const usual = median(mine.map((x) => db(x.volume)))
  const wanted = new Map(mine.map((x) => [x.id, goal.get(x.id)! + shift + clamp(db(x.volume) - usual, -4, 4) * 0.6 - loud.get(x.id)!]))
  const set = (x: Part): Part => {
    const by = wanted.get(x.id)
    if (by === undefined) return x
    // A fader ends at the top; what is missing comes from the boost before it.
    const boost = Math.min(12, Math.max(0, Math.ceil((by + 1) * 2) / 2))
    const { gain: _g, ...mix } = x.mix ?? {}
    const next = { ...mix, ...(boost ? { gain: boost } : {}) }
    const out = { ...x, volume: clamp(Math.round(10 ** ((by - boost) / 20) * 1000) / 1000, 0.01, 1) }
    if (Object.keys(next).length) out.mix = next
    else delete out.mix
    return out
  }
  return { ...p, parts: p.parts.map(set) }
}
