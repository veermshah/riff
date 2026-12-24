// What feedback can do with one click. A closed set: whoever suggests a fix,
// a measurement or a model, it is checked here against the song before it is
// offered, and it is an ordinary edit, so undo takes it back.

import { creditAi } from './backing'
import { FLAT, VOCAL_PRESETS, laneMix, partMix, presetOf as soundOf, type ChannelMix } from './mixer'
import {
  hasRoom, kindOf, layout, nextName, placesOf, splitSlot, stepSeconds, updateSection, type Lane, type Place, type Project
} from './project'
import { STEPS_PER_BAR, clamp } from './song'
import { TUNE_PRESETS, presetOf } from './vocals/tune'

export type Fix =
  /** The voice against everything else. */
  | { do: 'voice'; db: number }
  /** One instrument or track against everything else. */
  | { do: 'level'; id: string; db: number }
  | { do: 'tone'; id: string; band: 'low' | 'mid' | 'high'; db: number }
  /** Bring loud and quiet words closer together. */
  | { do: 'even'; lane: string }
  /** Take the edge off S sounds. */
  | { do: 'soften'; lane: string }
  /** One of the ready-made sounds for a voice. */
  | { do: 'sound'; lane: string; preset: string }
  | { do: 'tune'; lane: string; preset: 'natural' | 'pop' | 'tight' }
  /** Move the singing; below zero is earlier. */
  | { do: 'nudge'; lane: string; ms: number }
  | { do: 'shorten'; slot: string; bars: number }
  /** Have a new section written after this one. */
  | { do: 'add'; kind: 'pre-chorus' | 'chorus' | 'bridge' | 'break' | 'outro'; after: string }
  /** Have the notes of a section rewritten. */
  | { do: 'rework'; section: string; how: 'bigger' | 'sparser' }
  | { do: 'words'; lines: { from: string; to: string }[] }

export const FIX_KINDS = ['none', 'voice', 'level', 'tone', 'even', 'soften', 'sound', 'tune', 'nudge', 'shorten', 'add', 'rework', 'words'] as const

const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : 0)
const round = (v: number, to: number) => Math.round(v / to) * to
const lead = (p: Project) => p.lanes.filter((l) => l.kind === 'vocal' && l.clips.length && !l.muted)
const recorded = (l: Lane) => l.takes.filter((t) => t.kind === 'recorded' && l.clips.some((c) => c.take === t.id))

/** The fix if it can be done to this song as it is, tidied; null otherwise. */
export function checkFix(raw: unknown, p: Project): Fix | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const channel = p.parts.find((x) => x.id === r.id) ?? p.lanes.find((x) => x.id === r.id)
  const lane = lead(p).find((l) => l.id === r.lane)
  switch (r.do) {
    case 'voice': {
      const db = round(num(r.db, -10, 10), 0.5)
      const others = p.parts.length > 0 || p.lanes.some((l) => l.kind === 'music')
      return db && lead(p).length && others ? { do: 'voice', db } : null
    }
    case 'level': {
      const db = round(num(r.db, -6, 6), 0.5)
      return db && channel ? { do: 'level', id: channel.id, db } : null
    }
    case 'tone': {
      const db = round(num(r.db, -6, 6), 0.5)
      const band = (['low', 'mid', 'high'] as const).find((b) => b === r.band)
      return db && band && channel ? { do: 'tone', id: channel.id, band, db } : null
    }
    case 'even':
      return lane && laneMix(lane).comp < 0.75 ? { do: 'even', lane: lane.id } : null
    case 'soften':
      return lane && laneMix(lane).deess < 0.8 ? { do: 'soften', lane: lane.id } : null
    case 'sound': {
      const preset = VOCAL_PRESETS.find((x) => x.id === r.preset)
      return lane && preset && soundOf(laneMix(lane)) !== preset ? { do: 'sound', lane: lane.id, preset: preset.id } : null
    }
    case 'tune': {
      const preset = (['natural', 'pop', 'tight'] as const).find((x) => x === r.preset)
      if (!lane || !preset || lane.follows) return null
      // Nothing to do when it is tuned that way already.
      return recorded(lane).some((t) => !t.tune.on || presetOf(t.tune) !== preset) ? { do: 'tune', lane: lane.id, preset } : null
    }
    case 'nudge': {
      const ms = Math.round(num(r.ms, -250, 250))
      return lane && !lane.follows && Math.abs(ms) >= 10 ? { do: 'nudge', lane: lane.id, ms } : null
    }
    case 'shorten': {
      const at = layout(p).find((l) => l.slot.id === r.slot)
      const bars = Math.round(num(r.bars, 0, 16))
      return at && bars >= 1 && bars < at.section.bars ? { do: 'shorten', slot: at.slot.id, bars } : null
    }
    case 'add': {
      const kind = (['pre-chorus', 'chorus', 'bridge', 'break', 'outro'] as const).find((k) => k === r.kind)
      const at = p.slots.find((s) => s.id === r.after)
      return kind && at && hasRoom(p, 4) ? { do: 'add', kind, after: at.id } : null
    }
    case 'rework': {
      const how = (['bigger', 'sparser'] as const).find((h) => h === r.how)
      const section = p.sections.find((s) => s.id === r.section)
      const free = p.parts.some((x) => !x.locked)
      return how && section && free ? { do: 'rework', section: section.id, how } : null
    }
    case 'words': {
      const have = new Set(p.lyrics.split('\n').map((l) => l.trim()))
      const lines = (Array.isArray(r.lines) ? r.lines : []).slice(0, 8).flatMap((x) => {
        const { from, to } = (x ?? {}) as Record<string, unknown>
        if (typeof from !== 'string' || typeof to !== 'string') return []
        const [a, b] = [from.trim(), to.trim().replace(/\s*\n\s*/g, ' ').slice(0, 300)]
        // A header is not a line, and neither may one turn into the other.
        return a && b && a !== b && have.has(a) && !/^\[/.test(a) && !/^\[/.test(b) ? [{ from: a, to: b }] : []
      })
      return lines.length ? { do: 'words', lines } : null
    }
    default:
      return null
  }
}

/** Change how loud one group is against the rest. Faders stop at the top, so what is missing comes off everything else. */
function balance(p: Project, mine: (x: { id: string }) => boolean, db: number): Project {
  const group = [...p.parts, ...p.lanes].filter(mine)
  const top = Math.max(0.01, ...group.map((x) => x.volume))
  const gain = 10 ** (db / 20)
  const up = Math.min(gain, 1 / top)
  const down = up / gain
  const set = <T extends { id: string; volume: number }>(x: T): T => ({ ...x, volume: clamp(Math.round(x.volume * (mine(x) ? up : down) * 1000) / 1000, 0, 1) })
  return { ...p, parts: p.parts.map(set), lanes: p.lanes.map(set) }
}

const mixed = <T extends { mix?: Partial<ChannelMix> }>(x: T, patch: Partial<ChannelMix>): T => ({ ...x, mix: { ...x.mix, ...patch } })

/** Do it. Fixes that need music written go through `writes` instead and come back unchanged from here. */
export function applyFix(p: Project, raw: Fix, by?: string): Project {
  const fix = checkFix(raw, p)
  if (!fix) return p
  const lanes = (id: string, fn: (l: Lane) => Lane): Project => ({ ...p, lanes: p.lanes.map((l) => (l.id === id ? fn(l) : l)) })
  switch (fix.do) {
    case 'voice': {
      const voices = new Set(p.lanes.filter((l) => l.kind === 'vocal').map((l) => l.id))
      return balance(p, (x) => voices.has(x.id), fix.db)
    }
    case 'level':
      return balance(p, (x) => x.id === fix.id, fix.db)
    case 'tone': {
      const turn = (now: ChannelMix) => ({ [fix.band]: clamp(now[fix.band] + fix.db, -15, 15) })
      return {
        ...p, parts: p.parts.map((x) => (x.id === fix.id ? mixed(x, turn(partMix(x))) : x)),
        lanes: p.lanes.map((x) => (x.id === fix.id ? mixed(x, turn(laneMix(x))) : x))
      }
    }
    case 'even':
      return lanes(fix.lane, (l) => mixed(l, { comp: Math.min(1, Math.max(0.4, laneMix(l).comp + 0.2)) }))
    case 'soften':
      return lanes(fix.lane, (l) => mixed(l, { deess: Math.min(1, Math.max(0.4, laneMix(l).deess + 0.25)) }))
    case 'sound':
      return lanes(fix.lane, (l) => mixed(l, VOCAL_PRESETS.find((x) => x.id === fix.preset)!.mix))
    case 'tune':
      return lanes(fix.lane, (l) => {
        const mine = new Set(recorded(l).map((t) => t.id))
        return { ...l, takes: l.takes.map((t) => (mine.has(t.id) ? { ...t, tune: { ...t.tune, ...TUNE_PRESETS[fix.preset], on: true } } : t)) }
      })
    case 'nudge': {
      const step = stepSeconds(p.bpm)
      const move = <T extends Place>(c: T): T[] => {
        const start = c.start + fix.ms / 1000 / step
        if (start >= 0) return [{ ...c, start }]
        // The song has no time before its first beat, so that much is cut off the front.
        const cut = -start * step
        return c.length > cut ? [{ ...c, start: 0, offset: c.offset + cut, length: c.length - cut }] : []
      }
      return lanes(fix.lane, (l) => ({
        ...l, clips: l.clips.flatMap(move),
        takes: l.takes.map((t) => {
          const places = placesOf(t).flatMap(move)
          const whole = places.length === 1 && places[0].offset < 1e-6
          return { ...t, start: places[0]?.start ?? t.start, places: whole || !places.length ? undefined : places }
        })
      }))
    }
    case 'shorten': {
      // Only this place gets shorter, not everywhere the section plays.
      const own = splitSlot(p, fix.slot)
      return updateSection(own, own.slots.find((s) => s.id === fix.slot)!.section, { bars: fix.bars })
    }
    case 'words': {
      const swap = new Map(fix.lines.map((l) => [l.from, l.to]))
      return creditAi({ ...p, lyrics: p.lyrics.split('\n').map((l) => swap.get(l.trim()) ?? l).join('\n') }, 'lyrics', by)
    }
    default:
      return p
  }
}

const NEW_NAMES = { 'pre-chorus': 'Pre-Chorus', chorus: 'Chorus', bridge: 'Bridge', break: 'Break', outro: 'Outro' } as const

/** The request for the composer when a fix needs music written. */
export function writes(fix: Fix, p: Project): { prompt: string; section?: string } | null {
  if (fix.do === 'add') {
    const placed = layout(p)
    const i = placed.findIndex((l) => l.slot.id === fix.after)
    const names = p.sections.map((s) => s.name)
    const name = names.some((n) => kindOf(n) === fix.kind) ? nextName(NEW_NAMES[fix.kind], names) : NEW_NAMES[fix.kind]
    const next = placed[i + 1]?.section.name
    return { prompt: `Add a new section called "${name}" right after the ${placed.slice(0, i + 1).filter((l) => l.section.id === placed[i].section.id).length > 1 ? 'last ' : ''}"${placed[i]?.section.name}"${next ? `, before the "${next}"` : ', at the end'}. Write its notes so it brings something the song has not done yet, and keep every other section exactly as it is.` }
  }
  if (fix.do === 'rework') {
    return {
      section: fix.section,
      prompt: fix.how === 'bigger' ? 'Make this section feel bigger than the ones around it: fuller parts and more drive, but keep the chords and leave room for the voice.' : 'Thin this section out so the voice has room: fewer notes and simpler parts, with the chords and the groove kept.'
    }
  }
  return null
}

const dbs = (db: number) => `${Math.abs(db)} dB`

/** What the button says. */
export function fixLabel(fix: Fix, p: Project): string {
  const name = (id: string) => [...p.parts, ...p.lanes].find((x) => x.id === id)?.name ?? 'it'
  const one = lead(p).length < 2
  const voice = (id: string) => (one ? 'the vocal' : name(id))
  switch (fix.do) {
    case 'voice': return `Turn the vocal ${fix.db > 0 ? 'up' : 'down'} ${dbs(fix.db)}`
    case 'level': return `Turn ${name(fix.id)} ${fix.db > 0 ? 'up' : 'down'} ${dbs(fix.db)}`
    case 'tone': return `${fix.db > 0 ? 'Add' : 'Take off'} ${dbs(fix.db)} of ${{ low: 'low end', mid: 'middle', high: 'top end' }[fix.band]} ${fix.db > 0 ? 'to' : 'from'} ${name(fix.id)}`
    case 'even': return `Even out the level of ${voice(fix.lane)}`
    case 'soften': return `Soften the S sounds of ${voice(fix.lane)}`
    case 'sound': return `Give ${voice(fix.lane)} the “${VOCAL_PRESETS.find((x) => x.id === fix.preset)!.name}” sound`
    case 'tune': return `Tune ${voice(fix.lane)}, ${{ natural: 'lightly', pop: 'pop style', tight: 'tightly' }[fix.preset]}`
    case 'nudge': return `Move ${voice(fix.lane)} ${Math.abs(fix.ms)} ms ${fix.ms < 0 ? 'earlier' : 'later'}`
    case 'shorten': {
      const at = layout(p).find((l) => l.slot.id === fix.slot)
      return `Cut the ${at?.section.name ?? 'section'} to ${fix.bars} ${fix.bars === 1 ? 'bar' : 'bars'}`
    }
    case 'add': return `Write a ${NEW_NAMES[fix.kind].toLowerCase()}`
    case 'rework': return `Make the ${p.sections.find((s) => s.id === fix.section)?.name ?? 'section'} ${fix.how}`
    case 'words': return fix.lines.length === 1 ? 'Use the new line' : 'Use the new lines'
  }
}

/** Everything about a channel that isn't the default, for telling the AI what has been done already. */
export const channelNotes = (x: { mix?: Partial<ChannelMix> }) =>
  Object.entries(x.mix ?? {}).filter(([k, v]) => v !== FLAT[k as keyof ChannelMix]).map(([k, v]) => `${k} ${Math.round((v as number) * 10) / 10}`).join(', ')

export const barOf = (step: number) => Math.floor(step / STEPS_PER_BAR) + 1
