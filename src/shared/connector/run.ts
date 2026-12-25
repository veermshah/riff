// Carries out a connected assistant's request on a song. Nothing it sends is
// trusted: it goes through the same cleaning as any other AI's writing, and a
// request that can't be done as a whole changes nothing.

import { creditAi } from '../backing'
import { jobOf, normalizeWish, startingSound } from '../finish'
import { instrumentDef, isInstrument } from '../instruments'
import { ideaText, normalizeIdea, normalizeIdeaSections } from '../planner'
import { applyIdea, canLayOut } from '../planSong'
import {
  MAX_BARS, MAX_PARTS, MAX_SOUND, MAX_SECONDS, MAX_SLOTS, addSection, hasRoom, isBlank, kindOf, layout, newSection, newSlot, normalizeProject, relayout, songSeconds, updateSection,
  type Part, type Project, type Section
} from '../project'
import { STEPS_PER_BAR, clamp, cleanNotes, midiToPitch, newId, type Note } from '../song'
import { describeSong } from '../songwriter'
import { CRAFT, FEEL_GUIDE, instrumentGuide } from '../style'
import { describeRoom, isFast, lyricRoom, singPlan } from '../singPlan'
import type { ToolAnswer } from '../connectorCalls'

export interface Outcome extends ToolAnswer {
  /** The song with the change made. Missing when nothing changed. */
  project?: Project
  /** What happened, for the musician, after the assistant's name: "wrote the Chorus". */
  did?: string
}

/** Something the assistant can put right, told to it in words. */
class Refusal extends Error {}

type Args = Record<string, unknown>

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const listed = (names: string[]) => names.map((n) => `"${n}"`).join(', ') || 'none'
/** Names come from outside and end up on one line of the screen. */
const line = (s: string, max: number) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, max).trim()
const joined = (names: string[]) => (names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(''))

function words(args: Args, key: string, max: number): string {
  const v = args[key]
  if (typeof v !== 'string' || !v.trim()) throw new Refusal(`"${key}" is missing. It has to be text.`)
  if (v.length > max) throw new Refusal(`"${key}" is too long: ${v.length} characters, and ${max} is the most.`)
  return v
}

function sectionNamed(p: Project, name: string): Section {
  const s = p.sections.find((x) => same(x.name, name))
  if (!s) throw new Refusal(`There is no section called "${line(name, 40)}". The sections are ${listed(p.sections.map((x) => x.name))}.`)
  return s
}

const range = (part: Part) => {
  const d = instrumentDef(part.instrument)
  return d.role === 'drums' ? 'It uses drum names as pitches.' : `It sounds best from ${midiToPitch(d.home[0])} to ${midiToPitch(d.home[1])}.`
}

const noteText = (n: Note) => `${n.pitch}${n.roll ? `x${n.roll}` : ''} ${n.start} ${n.length} ${+n.velocity.toFixed(2)}`

function readSong(p: Project): string {
  const about = isBlank(p)
    ? `An empty song called "${p.title}", ${p.bpm} bpm, ${p.key}. It has one section so far, "${p.sections[0].name}", and no instruments.`
    : describeSong(p)
  return [about, p.idea && `The plan the musician has for it:\n${ideaText(p.idea)}`, p.lyrics.trim() ? `Lyrics:\n${p.lyrics.trim()}` : 'No lyrics yet.', describeRoom(lyricRoom(p), p.bpm)].filter(Boolean).join('\n\n')
}

function readSection(p: Project, args: Args): string {
  const s = sectionNamed(p, words(args, 'section', 200))
  const only = args.part === undefined ? null : words(args, 'part', 200)
  if (only && !p.parts.some((x) => same(x.name, only))) throw new Refusal(`There is no instrument called "${line(only, 40)}". The instruments are ${listed(p.parts.map((x) => x.name))}.`)
  const parts = p.parts.filter((x) => !only || same(x.name, only))
  const playing = parts.filter((x) => s.notes[x.id]?.length)
  const silent = parts.filter((x) => !playing.includes(x))
  return [
    `"${s.name}": ${s.bars} bars, steps 0 to ${s.bars * STEPS_PER_BAR - 1}. ${p.bpm} bpm, ${p.key}. Each note is: pitch start length velocity.`,
    ...playing.map((x) => `${x.name} (${x.instrument}${x.locked ? ', LOCKED' : ''}): ${s.notes[x.id].map(noteText).join(', ')}`),
    ...(silent.length ? [`Silent here: ${silent.map((x) => x.name).join(', ')}.`] : [])
  ].join('\n')
}

/** Anything of the musician's own that a new tempo or key would spoil. */
const performed = (p: Project) => p.lanes.some((l) => l.clips.length) || p.parts.some((x) => x.locked && p.sections.some((s) => s.notes[x.id]?.length))

function setSong(p: Project, args: Args): Outcome {
  const did: string[] = []
  let next = p
  if (args.title !== undefined) {
    next = { ...next, title: line(words(args, 'title', 200), 80) }
    if (next.title !== p.title) did.push(`named the song “${next.title}”`)
  }
  const wants = normalizeProject({ ...p, ...(args.bpm !== undefined ? { bpm: args.bpm } : {}), ...(args.key !== undefined ? { key: line(words(args, 'key', 200), 24) } : {}), ...(args.swing !== undefined ? { swing: args.swing } : {}) })
  if ((wants.bpm !== p.bpm || wants.key !== p.key) && performed(p)) {
    throw new Refusal("The musician has already played or recorded parts of this song, and those can't follow a new tempo or key. Leave both as they are; the musician can still change them in Riff.")
  }
  if (wants.bpm !== p.bpm) did.push(`set the tempo to ${wants.bpm}`)
  if (wants.key !== p.key) did.push(`set the key to ${wants.key}`)
  if (wants.swing !== p.swing) did.push('changed the swing')
  next = { ...next, bpm: wants.bpm, key: wants.key, swing: wants.swing }

  if (args.order !== undefined) {
    if (!Array.isArray(args.order) || !args.order.length || args.order.length > MAX_SLOTS || args.order.some((n) => typeof n !== 'string')) throw new Refusal(`"order" has to be a list of 1 to ${MAX_SLOTS} section names.`)
    const wanted = (args.order as string[]).map((n) => sectionNamed(p, n))
    const missing = p.sections.filter((s) => !wanted.includes(s))
    if (missing.length) throw new Refusal(`Leaving a section out of the order would delete it. Put ${listed(missing.map((s) => s.name))} somewhere too; the musician can remove sections in Riff.`)
    // Reuse the places sections already have, so recordings stay with them.
    const spare = [...p.slots]
    const slots = wanted.map((s) => {
      const i = spare.findIndex((slot) => slot.section === s.id)
      return i < 0 ? newSlot(s.id) : spare.splice(i, 1)[0]
    })
    if (slots.length !== p.slots.length || slots.some((s, i) => s.id !== p.slots[i].id)) {
      next = relayout(next, { slots })
      did.push('rearranged the sections')
    }
  }
  if (songSeconds(next) > MAX_SECONDS + 0.01 && songSeconds(next) > songSeconds(p)) throw new Refusal(`That would make the song longer than ${MAX_SECONDS / 60} minutes, which is the most Riff holds.`)
  if (!did.length) return { ok: true, text: 'Nothing to change: the song is already like that.' }
  return { ok: true, project: next, did: joined(did), text: `Done. ${describeSong(next).split('\n')[0]}\nOrder: ${layout(next).map((l) => l.section.name).join(' > ')}.` }
}

function makePart(p: Project, name: unknown, instrument: unknown, volume?: unknown): Part {
  const clean = line(typeof name === 'string' ? name : '', 40)
  if (!clean) throw new Refusal('The instrument needs a name.')
  if (!isInstrument(instrument)) throw new Refusal(`"${line(String(instrument ?? ''), 40)}" is not a sound Riff has. Pick one from the list in this tool's schema.`)
  if (p.parts.some((x) => same(x.name, clean))) throw new Refusal(`There is already an instrument called "${clean}".`)
  if (p.parts.length >= MAX_PARTS) throw new Refusal(`The song already has ${MAX_PARTS} instruments, which is the most Riff holds.`)
  // It starts out mixed for its job, next to the others that do the same.
  const seat = p.parts.filter((x) => jobOf(x) === jobOf({ name: clean, instrument })).length
  return { id: newId(), name: clean, instrument, ...startingSound({ name: clean, instrument }, {}, undefined, seat), volume: typeof volume === 'number' && Number.isFinite(volume) ? clamp(volume, 0, 1) : 0.8, muted: false, locked: false }
}

function writeSection(p: Project, args: Args): Outcome {
  const name = line(words(args, 'section', 200), 40)
  if (args.bars !== undefined && !(Number.isInteger(args.bars) && (args.bars as number) >= 1 && (args.bars as number) <= MAX_BARS)) throw new Refusal(`"bars" has to be a whole number from 1 to ${MAX_BARS}.`)
  const asked = args.bars as number | undefined
  const given = Array.isArray(args.parts) ? args.parts.filter((x): x is Args => !!x && typeof x === 'object') : []
  if (!given.length) throw new Refusal('"parts" has to list at least one instrument with its notes.')

  let next = p
  let section = p.sections.find((s) => same(s.name, name))
  const isNew = !section
  if (!section) {
    const bars = asked ?? 8
    const only = p.sections[0]
    if (p.sections.length === 1 && p.slots.length === 1 && !p.lanes.length && !Object.values(only.notes).some((n) => n.length)) {
      // The empty section every new song starts with becomes the first one written.
      next = updateSection(p, only.id, { name, kind: kindOf(name), bars })
      section = next.sections[0]
    } else {
      if (!hasRoom(p, bars)) throw new Refusal("There is no room for another section: the song is as long, or has as many sections, as Riff holds.")
      section = newSection(name, bars)
      next = addSection(p, section)
    }
  } else if (asked !== undefined && asked !== section.bars) {
    const cut = p.parts.filter((x) => x.locked && section!.notes[x.id]?.some((n) => n.start + n.length > asked * STEPS_PER_BAR))
    if (cut.length) throw new Refusal(`${listed(cut.map((x) => x.name))} is LOCKED and plays past bar ${asked}, so this section can't be made that short.`)
    next = updateSection(p, section.id, { bars: asked })
    if (songSeconds(next) > MAX_SECONDS + 0.01 && asked > section.bars) throw new Refusal(`That would make the song longer than ${MAX_SECONDS / 60} minutes, which is the most Riff holds.`)
    section = next.sections.find((s) => s.id === section!.id)!
  }

  const steps = section.bars * STEPS_PER_BAR
  const notes = { ...section.notes }
  const report: string[] = []
  const written: string[] = []
  for (const g of given) {
    const label = typeof g.part === 'string' ? g.part : ''
    let part = next.parts.find((x) => same(x.name, label))
    if (part?.locked) throw new Refusal(`"${part.name}" is LOCKED: the musician played it themselves. Leave it out and write the other instruments to fit it. Nothing was changed.`)
    if (!Array.isArray(g.notes)) throw new Refusal(`"${line(label, 40)}" needs a list of notes. An empty list makes it silent.`)
    if (!part) {
      if (g.instrument === undefined) throw new Refusal(`There is no instrument called "${line(label, 40)}". The instruments are ${listed(p.parts.map((x) => x.name))}. To add a new one, say which sound it uses in "instrument". Nothing was changed.`)
      part = makePart(next, label, g.instrument)
      next = { ...next, parts: [...next.parts, part] }
    }
    const clean = cleanNotes(g.notes, part.instrument, steps)
    if (g.notes.length && !clean.length) throw new Refusal(`None of the notes for "${part.name}" can be played: they need a pitch it knows and a start from 0 to ${steps - 1}. ${range(part)} Nothing was changed.`)
    if (clean.length) notes[part.id] = clean
    else delete notes[part.id]
    const lost = g.notes.length - clean.length
    report.push(`${part.name}: ${clean.length ? `${clean.length} notes` : 'silent'}${lost ? ` (${lost} left out: unknown pitch, outside the section, or doubled)` : ''}`)
    written.push(part.name)
  }
  const id = section.id
  next = { ...next, sections: next.sections.map((s) => (s.id === id ? { ...s, notes } : s)) }
  const place = isNew ? ' It is a new section at the end of the song; set_song can change the order.' : ''
  return { ok: true, project: next, did: `wrote ${joined(written)} in the ${section.name}`, text: `Wrote "${section.name}", ${section.bars} bars. ${report.join('; ')}.${place}` }
}

function setSound(p: Project, args: Args): Outcome {
  const did: string[] = []
  let next = p
  if (args.sound !== undefined) {
    const sound = line(words(args, 'sound', 1000), MAX_SOUND)
    if (sound !== p.sound) did.push('described the sound')
    next = { ...next, sound }
  }
  const given = Array.isArray(args.parts) ? args.parts.filter((x): x is Args => !!x && typeof x === 'object') : []
  const report: string[] = []
  for (const g of given) {
    const label = typeof g.part === 'string' ? g.part : ''
    const part = next.parts.find((x) => same(x.name, label))
    if (!part) throw new Refusal(`There is no instrument called "${line(label, 40)}". The instruments are ${listed(p.parts.map((x) => x.name))}. Nothing was changed.`)
    const notes = next.sections.flatMap((s) => s.notes[part.id] ?? [])
    const { mix: _m, feel: _f, ...plain } = part
    const volume = typeof g.volume === 'number' && Number.isFinite(g.volume) ? clamp(g.volume, 0, 1) : part.volume
    next = { ...next, parts: next.parts.map((x) => (x.id === part.id ? { ...plain, volume, ...startingSound(part, normalizeWish(g), notes) } : x)) }
    report.push(part.name)
  }
  if (report.length) did.push(`set the sound of ${joined(report)}`)
  if (!did.length) return { ok: true, text: 'Nothing to change. Give a "sound", or "parts" with their settings.' }
  return { ok: true, project: next, did: did.join(' and '), text: `Done.${report.length ? ` Set ${report.join(', ')}.` : ''}${next.sound ? ` The sound: ${next.sound}` : ''}` }
}

/** Lines the musician won't be able to sing in time, so the assistant can shorten them. */
function tooFast(p: Project): string {
  const lines = [...new Map(singPlan(p).filter(isFast).map((l) => [l.text, l])).values()].slice(0, 8)
  return lines.length
    ? ` These are too fast to sing at ${p.bpm} bpm; shorten them: ${lines.map((l) => `"${l.text.slice(0, 120)}" (${l.syllables.length} syllables, room for about ${l.room})`).join('; ')}.`
    : ''
}

function change(p: Project, tool: string, args: Args): Outcome {
  if (tool === 'read_song') return { ok: true, text: readSong(p) }
  if (tool === 'writing_guide') {
    return { ok: true, text: `When the musician names an artist or a song and you can search the web, look up the tempo, key, chords and form of a few fitting songs first, and work from what they share.\n\n${FEEL_GUIDE.replace('Fill in "sound" first. It is', 'Decide on the sound first and save it with set_sound. It is')}\n\n${CRAFT}\n\nInstruments by id (name, comfortable range, what it is good for; * marks the best-sounding ones and isn't part of the id):\n${instrumentGuide()}` }
  }
  if (tool === 'read_section') return { ok: true, text: readSection(p, args) }
  if (tool === 'set_song') return setSong(p, args)
  if (tool === 'write_section') return writeSection(p, args)
  if (tool === 'set_sound') return setSound(p, args)
  if (tool === 'write_lyrics') {
    // Line breaks stay; other control characters have no business in lyrics.
    const lyrics = words(args, 'lyrics', 20000).replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '')
    return lyrics === p.lyrics ? { ok: true, text: 'The lyrics already say exactly that.' } : { ok: true, project: { ...p, lyrics }, did: 'wrote the lyrics', text: `Saved ${lyrics.split('\n').filter((l) => l.trim() && !/^\s*\[/.test(l)).length} lines of lyrics.${tooFast({ ...p, lyrics })}` }
  }
  if (tool === 'write_plan') {
    const theme = words(args, 'theme', 1000)
    const given = Object.fromEntries((['title', 'pointOfView', 'mood', 'hook'] as const).filter((k) => args[k] !== undefined).map((k) => [k, line(words(args, k, 300), k === 'title' ? 80 : 300)]))
    if (args.sections !== undefined && !Array.isArray(args.sections)) throw new Refusal('"sections" has to be a list, each with a "name" and what it "says".')
    // The musician's own lines can only come from their notes, so nobody else gets to put words in their mouth.
    const sections = args.sections === undefined ? undefined : normalizeIdeaSections(args.sections).map((s) => ({ ...s, lines: p.idea?.sections?.find((x) => same(x.name, s.name))?.lines ?? [] }))
    const hookMine = given.hook === undefined || given.hook === p.idea?.hook ? p.idea?.hookMine : undefined
    const idea = normalizeIdea({ ...p.idea, theme, ...given, hookMine, ...(sections ? { sections } : {}) })!
    const lay = !!sections?.length && canLayOut(p)
    // A plan for a song that has begun is only written down; an empty song gets its sections from it.
    const next = lay ? applyIdea(p, idea) : { ...p, idea }
    return {
      ok: true, project: next, did: lay ? 'planned the song' : 'saved a plan for the song',
      text: lay ? `Saved the plan and laid out the song: ${layout(next).map((l) => `${l.section.name} (${l.section.bars} bars)`).join(' > ')}. The sections have no notes yet; use write_section.` : 'Saved the plan with the song.'
    }
  }
  if (tool === 'add_part') {
    const part = makePart(p, args.name, args.instrument, args.volume)
    return { ok: true, project: { ...p, parts: [...p.parts, part] }, did: `added ${part.name}`, text: `Added "${part.name}" (${part.instrument}). ${range(part)} It has no notes yet; use write_section.` }
  }
  throw new Refusal('Riff has no such tool.')
}

/** `by` is who gets the credit when notes or words were written. */
export function runTool(p: Project, tool: string, args: Args, by: string): Outcome {
  try {
    const out = change(p, tool, args)
    if (!out.project) return out
    const project = normalizeProject(out.project)
    return { ...out, project: tool === 'write_section' ? creditAi(project, 'notes', by) : tool === 'write_lyrics' ? creditAi(project, 'lyrics', by) : project }
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, text: err.message }
    throw err
  }
}

/** The name an assistant gives itself, made fit to show: "claude-ai" is the Claude app. */
export function clientName(raw: unknown): string {
  const name = line(typeof raw === 'string' ? raw : '', 200)
  if (/claude.?code/i.test(name)) return 'Claude Code'
  if (/claude|anthropic/i.test(name)) return 'Claude'
  if (/codex/i.test(name)) return 'Codex'
  if (/chatgpt|openai/i.test(name)) return 'ChatGPT'
  return name.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 30).trim() || 'An assistant'
}
