// Writes or reworks a whole song. First a plan: tempo, key, instruments and
// the order of sections, with a short brief for each. Then the notes, section
// by section, so a three-minute song is never one enormous answer.

import { callJson, type AiContext } from './claude'
import { NOTE_SCHEMA, compose } from './composer'
import { INSTRUMENTS, STEPS_PER_BAR, clamp, cleanNotes, newId, normalizeSong, spelled, type Instrument, type Note } from './song'
import {
  MAX_BARS, MAX_PARTS, MAX_SECONDS, MAX_SECTIONS, MAX_SLOTS, applyLoop, dropSilentParts, flatten, isBlank, kindOf, layout, loopOf, newSection, newSlot, nextName, normalizeProject,
  relayout, songSeconds, stepSeconds, type Part, type Project, type Section
} from './project'
import type { ChatTurn } from './ipc'
import { lyricBlocks, lyricsBySlot } from './lyricTiming'
import { ideaContext } from './lyrics'
import type { NoteText } from './notes'
import { FINISH_SCHEMA, jobOf, normalizeWish, startingSound, type Job, type Wish } from './finish'
import { ideaText } from './planner'
import { namesSomeone, withoutNames } from './names'
import { CRAFT, FEEL_GUIDE, instrumentGuide, namesIn, SOUND_SCHEMA, soundText } from './style'
import { studyText, type Study } from './study'
import { studyMusic } from './studyMusic'
import { countSyllables } from './syllables'
import { keepVersion } from './versions'
import { isMelodyPart } from './vocals/tune'

export interface ComposeSongRequest {
  prompt: string
  project: Project
  history: ChatTurn[]
  /** Change just this section; leave out to work on the whole song. */
  section?: string
  /** 'melody': write only a "Vocal" guide melody over the music that is there. 'part': rewrite one instrument. */
  task?: 'melody' | 'part'
  /** The instrument to rewrite, for 'part'. */
  part?: string
  /** The musician's notes behind the song's plan. */
  notes?: NoteText[]
}

export type ComposeSongResult = { ok: true; project: Project; message: string } | { ok: false; error: string }

/** What is being written right now, for the progress line. */
export type OnStage = (text: string) => void

interface PlanPart {
  name: string
  instrument: Instrument
  volume: number
  /** What the style asks of its sound and playing. */
  wish?: Wish
}
interface PlanSection {
  name: string
  bars: number
  write: boolean
  brief: string
}
export interface SongPlan {
  message: string
  title: string
  bpm: number
  key: string
  swing: number
  parts: PlanPart[]
  sections: PlanSection[]
  order: string[]
  /** The recipe for the whole sound, in words. */
  sound?: string
  /** Give instruments that are already there the plan's sound too. */
  remix?: boolean
}

const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['sound', 'message', 'title', 'bpm', 'key', 'swing', 'instruments', 'remix', 'sections', 'order'],
  properties: {
    sound: SOUND_SCHEMA,
    message: { type: 'string', description: 'One to three sentences to the musician about the song or what you changed.' },
    title: { type: 'string' },
    bpm: { type: 'integer', description: '40 to 220.' },
    key: { type: 'string', description: 'e.g. "A minor", "F# dorian".' },
    swing: { type: 'number', description: '0 (straight) to 0.5 (heavy swing).' },
    instruments: {
      type: 'array',
      description: 'Every instrument in the song, 4 to 8 of them.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'instrument', 'volume', 'finish'],
        properties: {
          name: { type: 'string', description: 'Unique, e.g. "Drums", "Rhodes", "Vocal".' },
          instrument: { type: 'string', enum: [...INSTRUMENTS] },
          volume: { type: 'number', description: '0 to 1. Riff balances the levels itself; use this to push one forward or hold one back.' },
          finish: FINISH_SCHEMA
        }
      }
    },
    remix: { type: 'boolean', description: 'True only when the musician asked for a different sound or mix, so instruments that are already there should get their "finish" from this plan too.' },
    sections: {
      type: 'array',
      description: 'Each different section once, however often it plays.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'bars', 'write', 'brief'],
        properties: {
          name: { type: 'string', description: 'Unique, e.g. "Intro", "Verse", "Pre-Chorus", "Chorus", "Bridge", "Final Chorus", "Outro".' },
          bars: { type: 'integer', description: `1 to ${MAX_BARS}; usually 4, 8 or 16.` },
          write: { type: 'boolean', description: 'True to write or rewrite its notes; false to keep an existing section exactly as it is.' },
          brief: {
            type: 'string',
            description: 'Two to four sentences for the arranger: chord progression with bar counts, which instruments play and what each does, energy, and how it leads into the next section.'
          }
        }
      }
    },
    order: { type: 'array', items: { type: 'string' }, description: 'Section names in playing order, repeats included.' }
  }
} as const

const PLAN_SYSTEM = `You are the producer inside Riff, a music studio. A musician tells you about a song and you plan its structure; an arranger then writes the notes of each section from your brief. The musician usually sings on it themselves, so leave space for a voice.

Instruments, chosen by id (name and comfortable range in brackets):
${instrumentGuide()}

${FEEL_GUIDE}

Planning a new song:
- Aim for 2:15 to 3:30 in total unless they ask for something else. One bar is four beats, so length in seconds = bars * 240 / bpm. Streaming listeners decide quickly: get to the voice within about 10 to 15 seconds and to the first chorus within about 50.
- Give it a real shape. Build and release energy by adding, removing and changing instruments between sections, not by repeating one loop. A last chorus that lifts, or a stripped-back bridge, is worth its own section.
- Reuse sections that should sound the same: list the name twice in the order. Verses usually share one section.
- Pick instruments that suit the style, each with a clear role. The ones marked * sound best, so use those unless the style really needs another. Keep the set small enough to hear every part.
- Write briefs like a producer talking to players: the pattern and who leans on what, chords by name with their colours, where it opens up and where it drops out. Give the song one hook a listener would remember.
- Set each instrument's finish the way a mixer in that style would. 0 everywhere is a valid answer for a plain, natural sound.
- If they want a melody to sing, include an instrument named exactly "Vocal" (instrument "lead" unless they say otherwise). It is a guide for the singer: one note per syllable, about C4 to A5.
- If the song has lyrics, follow their sections and mood, and give each lyric section enough bars to sing its lines. Each header says how many syllables follow it. Singing is comfortable at up to 3 syllables a second, so a section needs at least syllables × bpm ÷ 720 bars, rounded up to an even number, plus room to breathe.

Changing a song that exists:
- Change only what was asked. Set write to false for every section that stays as it is, and keep its exact name and bars.
- Keep instrument names the same so the mix survives. Keep the tempo and key unless the request needs them to change.
- A song that is one short loop is an idea to grow: keep that loop as the section it suits best unless they ask to change it.

LOCKED instruments were played by the musician. Never remove, rename or re-instrument them. When there are any, or there is recorded audio, don't change the key or tempo.`

const SECTION_SYSTEM = `You are the arranger inside Riff, a music studio. A producer has planned a song and you write the notes of one section at a time from the plan.

How the studio works:
- Time is in 16th-note steps; one bar is ${STEPS_PER_BAR} steps. A section of N bars has steps 0 to N*${STEPS_PER_BAR}-1, and every note must end inside it.
- Drum kits use sound names (kick, snare, clap, hat, openhat, tom, rim, crash, ride, cowbell) as pitches; every other instrument uses pitches like "C3". Bass instruments play one note at a time.
- Recorded instruments ring for about 3 seconds per note, so for chords held longer than that, strike them again each bar.
- Comfortable ranges:
${instrumentGuide()}

${CRAFT}

Write music that sounds intentional and like one song:
- Follow the brief's chords and roles. Leave out instruments that should be silent here.
- Take motifs, rhythms, voicings and register from the sections already written, and develop them.
- Follow the sound the song is going for, down to how each instrument would really be played in it.
- Leave space for the singer: busy parts sit in the gaps.
- Lead into the next section in the last bar (a fill, a pickup, a stop), and land on the downbeat of this one.
- A "Vocal" part is a guide melody for a person to learn and sing: one note per syllable of the lyrics for this section, stressed syllables on strong beats, at least 2 steps of rest between lines, about C4 to A5. Most steps between notes are small, and lines that match have matching melodies. Never crowd it: use the whole section, hold the ends of lines, and keep to the shortest note length you are given.
- LOCKED parts are the musician's own playing. They are kept as they are, so write the others to fit them and leave them out of your answer.`

const sectionSchema = (names: string[]) => ({
  type: 'object',
  additionalProperties: false,
  required: ['parts'],
  properties: {
    parts: {
      type: 'array',
      description: 'One entry per instrument that plays in this section.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['instrument', 'notes'],
        properties: { instrument: { type: 'string', enum: names }, notes: { type: 'array', items: NOTE_SCHEMA } }
      }
    }
  }
})

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

/** The shape of the song in words: enough to plan changes without every note. */
export function describeSong(p: Project): string {
  if (isBlank(p)) return '(empty: nothing composed yet)'
  const lines = [`"${p.title}", ${p.bpm} bpm, ${p.key}, swing ${p.swing}, ${mmss(songSeconds(p))} long.`]
  lines.push(`Instruments: ${p.parts.map((x) => `${x.name} (${x.instrument}, volume ${x.volume}${x.locked ? ', LOCKED' : ''})`).join('; ') || 'none'}.`)
  if (p.sound) lines.push(`Sound: ${p.sound}.`)
  for (const s of p.sections) {
    const playing = p.parts.filter((x) => s.notes[x.id]?.length).map((x) => `${x.name} (${s.notes[x.id].length} notes)`)
    lines.push(`Section "${s.name}": ${s.bars} bars. ${playing.length ? `Plays ${playing.join(', ')}.` : 'Empty.'}`)
  }
  lines.push(`Order: ${layout(p).map((l) => l.section.name).join(' > ')}.`)
  const music = p.lanes.filter((l) => l.clips.length)
  if (music.length) lines.push(`Recorded audio already on the timeline: ${music.map((l) => l.name).join(', ')}.`)
  return lines.join('\n')
}

const lyricsBlock = (p: Project) =>
  (p.idea ? `\n\nWhat the musician wants the song to be:\n${ideaText(p.idea)}` : '') + countedLyrics(p.lyrics)

/** The lyrics with the number of syllables under each header, so the music can make time for them. */
function countedLyrics(lyrics: string): string {
  const blocks = lyricBlocks(lyrics)
  if (!blocks.length) return ''
  return `\n\nLyrics:\n${blocks.map((b) => [
    `${b.label ? `[${b.label}]` : ''}${b.lines.length ? `${b.label ? ' ' : ''}(${b.lines.reduce((n, l) => n + countSyllables(l), 0)} syllables)` : ''}`, ...b.lines
  ].join('\n')).join('\n\n')}`
}

/** The words a section's melody has to carry, counted, and how short its notes may get. */
function wordsFor(p: Project, section: Section): string {
  if (!p.parts.some((x) => !x.locked && isMelodyPart(x))) return ''
  const words = lyricsBySlot(p)
  const at = layout(p).find((l) => l.section.id === section.id && words.has(l.slot.id))
  if (!at) return ''
  const shortest = [1, 2, 3, 4].find((s) => s * stepSeconds(p.bpm) >= 0.19) ?? 4
  const lines = words.get(at.slot.id)!.map((l, i) => `${i + 1}. ${l} (${countSyllables(l)})`)
  return `\n\nWords sung here, with their syllables counted. The Vocal part has exactly that many notes for each line, and never less than ${shortest} step${shortest === 1 ? '' : 's'} from one note to the next, or nobody can sing it:\n${lines.join('\n')}`
}

/** Sections laid out from a plan, waiting for their first notes. */
const laidOut = (p: Project) => !!p.idea?.sections?.length && !p.lanes.some((l) => l.clips.length) && p.sections.every((s) => Object.values(s.notes).every((n) => !n.length))

const turns = (history: ChatTurn[]) => history.slice(-8).map((t) => ({ role: t.role, content: t.text }))

/** Trust nothing in a plan: unique names, sane sizes, and an order that only uses real sections. */
export function normalizePlan(raw: Record<string, unknown>, project: Project): SongPlan {
  // Names were for understanding the request; what is made from it stands on its own.
  const names = namesIn(raw.sound)
  const plain = (v: unknown) => (typeof v === 'string' ? withoutNames(v, names) : '')
  const given = (Array.isArray(raw.instruments) ? raw.instruments : []) as (Record<string, unknown> | null)[]
  const base = normalizeSong({ title: plain(raw.title), bpm: raw.bpm, key: raw.key, swing: raw.swing, bars: 1, tracks: given.map((x) => ({ ...x, name: plain(x?.name) })) })
  const parts: PlanPart[] = []
  base.tracks.forEach((t, i) => {
    if (parts.some((x) => same(x.name, t.name))) return
    parts.push({ name: t.name, instrument: t.instrument, volume: t.volume, wish: normalizeWish(given[i]?.finish) })
  })
  const sections: PlanSection[] = []
  for (const x of Array.isArray(raw.sections) ? raw.sections : []) {
    const r = (x ?? {}) as Record<string, unknown>
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, 40) : ''
    if (!name || sections.length >= MAX_SECTIONS || sections.some((s) => same(s.name, name))) continue
    const old = project.sections.find((s) => same(s.name, name))
    // Only a section that exists can be kept.
    const write = r.write !== false || !old
    const bars = write && typeof r.bars === 'number' && Number.isFinite(r.bars) ? clamp(Math.round(r.bars), 1, MAX_BARS) : (old?.bars ?? 8)
    sections.push({ name, bars, write, brief: plain(r.brief) })
  }
  const order = (Array.isArray(raw.order) ? raw.order : []).flatMap((n) => {
    const s = typeof n === 'string' ? sections.find((x) => same(x.name, n)) : undefined
    return s ? [s.name] : []
  })
  // Keep within the longest song the timeline holds.
  const room = MAX_SECONDS / stepSeconds(base.bpm)
  let used = 0
  const fits = (order.length ? order : sections.map((s) => s.name)).slice(0, MAX_SLOTS).filter((name) => {
    const steps = sections.find((s) => s.name === name)!.bars * STEPS_PER_BAR
    if (used && used + steps > room) return false
    used += steps
    return true
  })
  return {
    message: typeof raw.message === 'string' && raw.message ? raw.message : 'Done.',
    title: base.title, bpm: base.bpm, key: base.key, swing: base.swing, parts, sections,
    order: fits, sound: soundText(raw.sound), remix: raw.remix === true
  }
}

/** The project with the plan's structure: kept sections untouched, the rest waiting for notes. */
export function applyPlan(p: Project, plan: SongPlan): Project {
  const locked = p.parts.filter((x) => x.locked)
  const parts: Part[] = [...locked]
  const seats: Record<Job, number> = { drums: 0, bass: 0, chords: 0, pad: 0, color: 0, guide: 0 }
  for (const x of plan.parts) {
    if (parts.length >= MAX_PARTS) break
    if (parts.some((y) => same(y.name, x.name))) continue
    const old = p.parts.find((y) => same(y.name, x.name))
    const { wish, ...info } = x
    const job = jobOf(x)
    const sound = startingSound(x, wish, undefined, seats[job]++)
    // What the musician has set stays, unless a different sound is what they asked for.
    parts.push(old ? { ...old, ...info, ...(plan.remix ? sound : {}) } : { id: newId(), ...info, ...sound, muted: false, locked: false })
  }
  // An instrument the plan forgot still plays in the sections it left alone.
  const keeping = plan.sections.filter((s) => !s.write).map((s) => p.sections.find((x) => same(x.name, s.name))!)
  for (const old of p.parts) {
    if (parts.length < MAX_PARTS && !parts.some((y) => y.id === old.id) && keeping.some((s) => s.notes[old.id]?.length)) parts.push(old)
  }

  const instrumentChanged = (id: string) => p.parts.find((x) => x.id === id)?.instrument !== parts.find((x) => x.id === id)?.instrument
  const sections: Section[] = plan.sections.map((s) => {
    const old = p.sections.find((x) => same(x.name, s.name))
    const steps = s.bars * STEPS_PER_BAR
    const notes: Section['notes'] = {}
    for (const part of parts) {
      const list = old?.notes[part.id]
      if (!list?.length || (s.write && !part.locked)) continue
      const kept = s.bars < old!.bars || instrumentChanged(part.id) ? cleanNotes(list, part.instrument, steps) : list
      if (kept.length) notes[part.id] = kept
    }
    return old ? { ...old, bars: s.bars, notes } : { ...newSection(s.name, s.bars, notes), kind: kindOf(s.name) }
  })
  const byName = new Map(sections.map((s) => [s.name.toLowerCase(), s]))
  // Reuse the places sections already have, so recorded vocals stay with them.
  const spare = [...p.slots]
  const slots = plan.order.map((name) => {
    const s = byName.get(name.toLowerCase()) ?? sections.find((x) => same(x.name, name))!
    const i = spare.findIndex((slot) => slot.section === s.id)
    return i < 0 ? newSlot(s.id) : spare.splice(i, 1)[0]
  })
  // Neither played parts nor recordings survive a change of tempo or key.
  const lockedMusic = locked.length > 0 || p.lanes.some((l) => l.clips.length)
  const next: Project = {
    // A title the musician chose for their plan stays.
    ...p, title: p.idea?.title === p.title ? p.title : plan.title, swing: plan.swing, parts, ...(plan.sound ? { sound: plan.sound } : {}),
    bpm: lockedMusic ? p.bpm : plan.bpm, key: lockedMusic ? p.key : plan.key
  }
  return normalizeProject(relayout(next, { sections, slots }))
}

const notesJson = (p: Project, s: Section) =>
  JSON.stringify(p.parts.filter((x) => s.notes[x.id]?.length).map((x) => ({ instrument: x.name, notes: spelled(s.notes[x.id]) })))

function planText(p: Project, plan: SongPlan): string {
  return [
    `Song: "${p.title}", ${p.bpm} bpm, ${p.key}, swing ${p.swing}.`,
    ...(p.sound ? [`Sound: ${p.sound}.`] : []),
    `Instruments: ${p.parts.map((x) => `${x.name} (${x.instrument}${x.locked ? ', LOCKED' : ''})`).join('; ')}.`,
    `Order: ${plan.order.join(' > ')}.`,
    ...plan.sections.map((s) => `"${s.name}" (${s.bars} bars): ${s.brief}`)
  ].join('\n')
}

async function writeSection(ai: AiContext, p: Project, plan: SongPlan, target: PlanSection, done: Section[], prompt: string, emptyIsFine: boolean): Promise<{ ok: true; notes: Record<string, Note[]> } | { ok: false; error: string }> {
  const section = p.sections.find((s) => same(s.name, target.name))!
  const free = p.parts.filter((x) => !x.locked)
  const mine = p.parts.filter((x) => x.locked && section.notes[x.id]?.length)
  const shared = [
    `The musician asked: ${prompt}`,
    planText(p, plan) + lyricsBlock(p) + (p.study ? `\n\n${studyText(p.study)}` : ''),
    ...done.map((s) => `Already written, "${s.name}" (${s.bars} bars):\n${notesJson(p, s)}`)
  ].join('\n\n')
  const lockedNotes = mine.length ? `\n\nLOCKED parts in this section, already there:\n${JSON.stringify(mine.map((x) => ({ instrument: x.name, notes: spelled(section.notes[x.id]) })))}` : ''
  const res = await callJson<{ parts?: unknown }>(ai, {
    system: SECTION_SYSTEM,
    messages: [
      {
        role: 'user',
        content: [
          // The same for every section written after the first, so it is only paid for once.
          { type: 'text', text: shared, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: `Write "${target.name}": ${target.bars} bars, steps 0 to ${target.bars * STEPS_PER_BAR - 1}.${wordsFor(p, section)}${lockedNotes}` }
        ]
      }
    ],
    schema: sectionSchema(free.map((x) => x.name)),
    tooLongMessage: `"${target.name}" was too long to finish.`
  })
  if (!res.ok) return res
  const notes: Record<string, Note[]> = {}
  for (const raw of Array.isArray(res.data.parts) ? res.data.parts : []) {
    const r = (raw ?? {}) as { instrument?: unknown; notes?: unknown }
    const part = free.find((x) => typeof r.instrument === 'string' && same(x.name, r.instrument))
    if (!part) continue
    const clean = cleanNotes(r.notes, part.instrument, target.bars * STEPS_PER_BAR)
    if (clean.length) notes[part.id] = clean
  }
  if (!Object.keys(notes).length && !mine.length && !emptyIsFine) return { ok: false, error: `"${target.name}" came back empty.` }
  return { ok: true, notes }
}

/**
 * Real facts about the music the request names, before anything is written. A
 * new song always gets the chance; later only when something new is named.
 */
async function lookUp(ai: AiContext, p: Project, prompt: string, stage: OnStage): Promise<Study | undefined> {
  if (!isBlank(p) && !namesSomeone(prompt)) return p.study
  stage(namesSomeone(prompt) ? 'Looking up the music you named' : 'Getting ready')
  // Without it the song still gets written, from what the AI remembers.
  return (await studyMusic(ai, prompt).catch(() => undefined)) ?? p.study
}

const looked = (now?: Study, before?: Study) => (now?.songs.length && now !== before
  ? ` I looked up ${now.songs.length === 1 ? `"${now.songs[0].title}"` : `${now.songs.length} songs`}${now.about ? ` (${now.about})` : ''} first; what I found is below.` : '')

/** Plan the song, then write what the plan asks for. */
async function composeWhole(ai: AiContext, req: ComposeSongRequest, stage: OnStage): Promise<ComposeSongResult> {
  const study = await lookUp(ai, req.project, req.prompt, stage)
  if (ai.signal?.aborted) return { ok: false, error: 'Cancelled.' }
  stage('Planning the song')
  const p: Project = study ? { ...req.project, study } : req.project
  const notes = p.idea ? ideaContext(undefined, req.notes ?? []) : ''
  const fresh = laidOut(p) ? '\n\nNothing is composed yet. The musician planned these sections, so write all of them and keep their names, their order and the title. Tempo, key and instruments are yours to choose.' : ''
  const planned = await callJson(ai, {
    system: PLAN_SYSTEM,
    messages: [...turns(req.history), { role: 'user', content: `${notes}Current song:\n${describeSong(p)}${lyricsBlock(p)}${fresh}${study ? `\n\n${studyText(study)}` : ''}\n\nRequest: ${req.prompt}` }],
    schema: PLAN_SCHEMA as unknown as Record<string, unknown>
  })
  if (!planned.ok) return planned
  const plan = normalizePlan(planned.data, p)
  if (!plan.sections.length || !plan.parts.length) return { ok: false, error: 'The plan came back empty. Try again.' }
  return writePlan(ai, p, { ...plan, message: plan.message + looked(study, req.project.study) }, req.prompt, stage)
}

const GUIDE = 'Vocal'

/** A singable melody for the lyrics, leaving every other instrument exactly as it is. */
async function composeMelody(ai: AiContext, req: ComposeSongRequest, stage: OnStage): Promise<ComposeSongResult> {
  const p = req.project
  const held = new Set(p.parts.filter((x) => x.locked).map((x) => x.id))
  const isGuide = (x: { name: string }) => same(x.name, GUIDE)
  const frozen: Project = { ...p, parts: p.parts.map((x) => ({ ...x, locked: !isGuide(x) })) }
  const plan: SongPlan = {
    message: 'I wrote a guide melody for your lyrics on the Vocal track. Play it to learn it, then mute it and sing.',
    title: p.title, bpm: p.bpm, key: p.key, swing: p.swing,
    parts: [{ name: GUIDE, instrument: p.parts.find(isGuide)?.instrument ?? 'lead', volume: 0.7 }],
    sections: p.sections.map((s) => ({
      name: s.name, bars: s.bars, write: true,
      brief: `Write only the ${GUIDE} melody, to sing the lyrics that belong to this section. If it has no lyrics (an intro or a break), leave it silent.`
    })),
    order: layout(p).map((l) => l.section.name)
  }
  const res = await writePlan(ai, frozen, plan, req.prompt, stage, true)
  if (!res.ok) return res
  if (!res.project.parts.some(isGuide)) return { ok: false, error: 'No melody came back. Try again.' }
  return { ...res, project: { ...res.project, parts: res.project.parts.map((x) => ({ ...x, locked: held.has(x.id) })) } }
}

/** One instrument written again, with everything around it as it is. What it played before is kept as a version. */
async function composePart(ai: AiContext, req: ComposeSongRequest, stage: OnStage): Promise<ComposeSongResult> {
  const p = req.project
  const part = p.parts.find((x) => x.id === req.part)
  if (!part) return { ok: false, error: 'That instrument is no longer in the song.' }
  const here = (s: Section) => (req.section ? s.id === req.section : !!s.notes[part.id]?.length)
  const plays = (s: Section) => (s.notes[part.id]?.length ? `What it plays there now:\n${JSON.stringify(spelled(s.notes[part.id]))}` : 'It is silent there now.')
  const plan: SongPlan = {
    message: `Here is another ${part.name}. The one you had is still there: flip between them on its track.`,
    title: p.title, bpm: p.bpm, key: p.key, swing: p.swing,
    parts: [{ name: part.name, instrument: part.instrument, volume: part.volume }],
    sections: p.sections.map((s) => ({
      name: s.name, bars: s.bars, write: here(s),
      brief: here(s) ? `Rewrite only the ${part.name}, for the musician's request and to fit what the others play. Keep what they didn't ask to change. ${plays(s)}` : ''
    })),
    order: layout(p).map((l) => l.section.name)
  }
  if (!plan.sections.some((s) => s.write)) return { ok: false, error: `The ${part.name} doesn't play anywhere yet. Choose a section for it first.` }
  const held = new Set(p.parts.filter((x) => x.locked).map((x) => x.id))
  const res = await writePlan(ai, { ...p, parts: p.parts.map((x) => ({ ...x, locked: x.id !== part.id })) }, plan, req.prompt, stage, true)
  if (!res.ok) return res
  const parts = p.parts.map((x) => ({ ...(res.project.parts.find((y) => y.id === x.id) ?? x), locked: held.has(x.id) }))
  return { ...res, project: keepVersion(p, { ...res.project, parts }, part.id) }
}

/** Write the first new section, then the others side by side with that one to follow. */
async function writePlan(ai: AiContext, was: Project, plan: SongPlan, prompt: string, stage: OnStage, emptyIsFine = false): Promise<ComposeSongResult> {
  let project = applyPlan(was, plan)
  const free = project.parts.some((x) => !x.locked)
  // The chorus sets up everything else, so it goes first.
  const todo = free ? plan.sections.filter((s) => s.write && project.sections.some((x) => same(x.name, s.name))) : []
  const lead = todo.find((s) => kindOf(s.name) === 'chorus') ?? todo[0]
  const kept = project.sections.filter((s) => plan.sections.some((x) => !x.write && same(x.name, s.name))).slice(0, 2)
  const failed: string[] = []
  let finished = 0

  /** What a section played before, for when its rewrite doesn't arrive. */
  const before = (s: PlanSection): Section['notes'] => {
    const old = was.sections.find((x) => same(x.name, s.name))
    return Object.fromEntries(project.parts.flatMap((part) => {
      const notes = cleanNotes(old?.notes[part.id] ?? [], part.instrument, s.bars * STEPS_PER_BAR)
      return notes.length ? [[part.id, notes]] : []
    }))
  }

  // Several sections write at once; the progress line shows their total.
  const counts = new Map<string, number>()
  const write = async (s: PlanSection, done: Section[]) => {
    const sub: AiContext = {
      ...ai,
      onProgress: (n) => {
        counts.set(s.name, n)
        ai.onProgress([...counts.values()].reduce((a, b) => a + b, 0))
      }
    }
    const res = await writeSection(sub, project, plan, s, done, prompt, emptyIsFine)
    finished++
    if (!res.ok) failed.push(s.name)
    const notes = res.ok ? res.notes : before(s)
    const heldIds = new Set(project.parts.filter((x) => x.locked).map((x) => x.id))
    const fill = (x: Section): Section => ({ ...x, notes: { ...notes, ...Object.fromEntries(Object.entries(x.notes).filter(([id]) => heldIds.has(id))) } })
    project = { ...project, sections: project.sections.map((x) => (same(x.name, s.name) ? fill(x) : x)) }
    if (finished < todo.length) stage(`Wrote ${finished} of ${todo.length} sections`)
    return res
  }

  if (lead) {
    stage(`Writing the ${lead.name}`)
    const first = await write(lead, kept)
    if (!first.ok) return first
    const anchor = [...kept, project.sections.find((s) => same(s.name, lead.name))!]
    const queue = todo.filter((s) => s !== lead)
    // Three at a time keeps well inside a new account's rate limits.
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) await write(s, anchor)
    }))
    if (ai.signal?.aborted) return { ok: false, error: 'Cancelled.' }
  }
  const note = failed.length ? ` I couldn't finish ${failed.map((n) => `"${n}"`).join(' and ')}; ask me to write ${failed.length > 1 ? 'them' : 'it'} again.` : ''
  return { ok: true, project: dropSilentParts(project), message: plan.message + note }
}

/** Change one section, with the rest of the song described around it. */
async function composeOne(ai: AiContext, req: ComposeSongRequest, stage: OnStage): Promise<ComposeSongResult> {
  const p = req.project
  const section = p.sections.find((s) => s.id === req.section) ?? p.sections[0]
  const study = await lookUp(ai, p, req.prompt, stage)
  if (ai.signal?.aborted) return { ok: false, error: 'Cancelled.' }
  stage(`Writing the ${section.name}`)
  const loop = loopOf(p, section.id)
  const others = p.sections.filter((s) => s.id !== section.id)
  const context = others.length
    ? `The loop is the "${section.name}" section of a full song. Change only this section. Tempo, key and swing belong to the whole song, so keep them unless the request is about them.\n${describeSong(p)}\n\nFor reference, "${others[0].name}":\n${notesJson(p, others[0])}${lyricsBlock(p)}${wordsFor(p, section)}`
    : ''
  const res = await compose(ai, {
    prompt: req.prompt, song: loop, history: req.history, lockedTrackIds: loop.tracks.filter((t) => t.locked).map((t) => t.id)
  }, [context, study && studyText(study)].filter(Boolean).join('\n\n'))
  if (!res.ok) return res
  // Instruments that are new here start out mixed, like the ones in a planned song.
  const seats: Record<Job, number> = { drums: 0, bass: 0, chords: 0, pad: 0, color: 0, guide: 0 }
  const tracks = res.song.tracks.map((t) => {
    const seat = seats[jobOf(t, t.notes)]++
    return p.parts.some((x) => x.id === t.id) ? t : { ...t, ...startingSound(t, {}, t.notes, seat) }
  })
  const next = applyLoop(p, section.id, { ...res.song, tracks }, others.length ? 'here' : 'everywhere')
  return { ok: true, project: normalizeProject({ ...dropSilentParts(next), ...(study ? { study } : {}) }), message: res.message + looked(study, p.study) }
}

/** Plans refer to sections by name, so every section needs its own. */
function uniqueNames(p: Project): Project {
  const seen: string[] = []
  const sections = p.sections.map((s) => {
    const name = seen.some((n) => same(n, s.name)) ? nextName(s.name, [...seen, ...p.sections.map((x) => x.name)]) : s.name
    seen.push(name)
    return name === s.name ? s : { ...s, name }
  })
  return { ...p, sections }
}

export function composeSong(ai: AiContext, req: ComposeSongRequest, stage: OnStage = () => {}): Promise<ComposeSongResult> {
  const run = req.task === 'melody' ? composeMelody : req.task === 'part' ? composePart : req.section ? composeOne : composeWhole
  return run(ai, { ...req, project: uniqueNames(req.project) }, stage)
}

/** What lyric and vocal helpers need to know about the music. */
export const songFacts = (p: Project) => {
  const { title, bpm, key, tracks } = flatten(p)
  return { title, bpm, key, tracks: tracks.map(({ name, instrument }) => ({ name, instrument })) }
}
