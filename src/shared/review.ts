// Turns measurements, lyrics and the shape of a song into feedback worth
// having. The model reads; it never hears the song, and it is told so.

import { callJson, type AiContext } from './claude'
import type { Facts } from './feedback'
import { FIX_KINDS, barOf, channelNotes, checkFix, type Fix } from './fixes'
import { ideaText } from './planner'
import { layout, stepSeconds, totalSteps, type Project } from './project'
import { readings } from './readings'
import { STEPS_PER_BAR } from './song'
import { presetOf } from './vocals/tune'

export interface ReviewSongRequest {
  project: Project
  facts: Facts
}

export interface ReviewPoint {
  title: string
  text: string
  /** Where in the song, steps. */
  at?: number
  fix?: Fix
}

export interface Review {
  message: string
  works: string[]
  points: ReviewPoint[]
}

export type ReviewSongResult = { ok: true; review: Review } | { ok: false; error: string }

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'works', 'points'],
  properties: {
    message: { type: 'string', description: 'One or two sentences: where this song stands and the one thing to do next.' },
    works: { type: 'array', items: { type: 'string' }, description: 'Two to four things that work and should stay, each specific to this song.' },
    points: {
      type: 'array',
      description: 'The three to six things most worth fixing, most important first.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'text', 'where', 'bar', 'fix'],
        properties: {
          title: { type: 'string', description: 'A few words, e.g. "The voice disappears in the chorus".' },
          text: { type: 'string', description: 'What it does to the listener, the measurement or line behind it, and what to try. Two or three sentences.' },
          where: { type: 'string', description: 'The section, e.g. "S3". Empty when it is about the whole song.' },
          bar: { type: 'integer', description: 'The bar of the song to listen from, counted from 1. 0 when there is no single place.' },
          fix: {
            type: 'object',
            additionalProperties: false,
            required: ['action', 'target', 'option', 'amount', 'lines'],
            properties: {
              action: { type: 'string', enum: [...FIX_KINDS], description: 'What one click should do, or "none".' },
              target: { type: 'string', description: 'A track ("T2") or section ("S3"), as the action needs.' },
              option: { type: 'string' },
              amount: { type: 'number' },
              lines: {
                type: 'array',
                description: 'For "words" only.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['from', 'to'],
                  properties: { from: { type: 'string', description: 'The line exactly as it is in the lyrics.' }, to: { type: 'string' } }
                }
              }
            }
          }
        }
      }
    }
  }
}

const SYSTEM = `You give feedback on songs inside Riff, a music studio. The person made this song and sings it themselves. You are the producer friend they trust: concrete, kind, and honest.

You cannot hear the song. You get measurements Riff took of the audio, the arrangement, and the lyrics. Never write as if you had listened ("I love how your voice..."), never describe a tone of voice or a sound you have no measurement for, and only use numbers that are in the measurements.

What makes it useful:
- Choose. The three to six things that would change the song most, not everything that could be said. A small tuning slip matters less than a chorus that never arrives.
- Be specific: name the section, the bar, the line, the number, and what the listener notices because of it. Say cents and decibels in plain words too.
- Respect choices. Free timing, a dark mix or a song without a bridge can be right. Say what it costs and let them decide.
- Lyrics: quote the line. Look for the place where the writing goes general, a verse that repeats what is known, a hook that is hard to sing. Suggest new words only when you have a better line in their voice, and never for a line that already carries the song.
- What works has to be as concrete as what doesn't. No praise for effort, no superlatives, no scores or grades.
- If there is little to go on yet, say so and tell them what to do first.

One-click fixes, for "fix":
- voice: amount in dB, -10 to 10. Turns all vocals up or down against the band.
- level: target a track, amount in dB, -6 to 6.
- tone: target a track, option "low", "mid" or "high", amount in dB, -6 to 6.
- even: target a vocal track. Brings loud and quiet words closer together.
- soften: target a vocal track. Takes the edge off S sounds.
- sound: target a vocal track, option "clean", "warm", "pop" or "intimate". Sets its tone, compression and space together.
- tune: target a vocal track, option "natural", "pop" or "tight".
- nudge: target a vocal track, amount in milliseconds, below zero for earlier.
- shorten: target a section, amount the new number of bars.
- add: target the section it goes after, option "pre-chorus", "chorus", "bridge", "break" or "outro".
- rework: target a section, option "bigger" or "sparser". Rewrites its notes.
- words: lines to replace in the lyrics, each with the line exactly as it stands and the new one.
- none: when a person has to do it, like singing something again.
Suggest a fix only if it really does what your text says. Use "", 0 and [] for what an action doesn't need.`

const clock = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`

interface Names {
  sections: { name: string; slot: string; section: string; from: number }[]
  tracks: string[]
}

const namesIn = (p: Project): Names => ({
  sections: layout(p).map((l, i) => ({ name: `S${i + 1}`, slot: l.slot.id, section: l.section.id, from: l.from })),
  tracks: [...p.parts, ...p.lanes].map((x) => x.id)
})

/** The song as the model gets it. */
export function describeForReview(p: Project, f: Facts): string {
  const names = namesIn(p)
  const seen = new Map<string, string>()
  const step = stepSeconds(p.bpm)
  const sections = layout(p).map((l, i) => {
    const m = f.sections.find((s) => s.slot === l.slot.id)
    const same = seen.get(l.section.id)
    if (!same) seen.set(l.section.id, `S${i + 1}`)
    const playing = p.parts.filter((x) => !x.muted && !p.bandMuted && l.section.notes[x.id]?.length).map((x) => x.name)
    return [
      `S${i + 1} "${l.section.name}": ${clock(l.from * step)}, bars ${barOf(l.from)} to ${barOf(l.to - 1)}`,
      same ? `the same music as ${same}` : playing.length ? `plays ${playing.join(', ')}` : 'no instruments playing',
      m && m.loudness > -69 && `loudness ${m.loudness.toFixed(1)} LUFS`,
      m?.voice !== undefined && `voice ${m.voice >= 0 ? '+' : ''}${m.voice.toFixed(1)} dB against the band`
    ].filter(Boolean).join(', ')
  })
  const tracks = [...p.parts, ...p.lanes].map((x) => {
    const lane = 'takes' in x ? x : null
    const tunes = [...new Set(lane?.takes.filter((t) => t.kind === 'recorded' && lane.clips.some((c) => c.take === t.id)).map((t) => (t.tune.on ? (presetOf(t.tune) ?? 'custom') : 'off')))]
    const kind = lane ? (lane.kind === 'music' ? 'backing audio' : lane.follows ? `${lane.follows.part} made from another vocal track` : lane.takes.every((t) => t.kind === 'generated') ? 'computer voice' : 'vocal, sung by them') : (x as { instrument: string }).instrument
    return `T${names.tracks.indexOf(x.id) + 1} "${x.name}": ${kind}, volume ${Math.round(x.volume * 100)}%${x.muted || (!lane && p.bandMuted) ? ', muted' : ''}${tunes.length ? `, tuning ${tunes.join(' and ')}` : ''}${channelNotes(x) ? `, ${channelNotes(x)}` : ''}${'locked' in x && x.locked ? ', played by them' : ''}`
  })
  const measured = readings(f, p).map((r) => `- ${r.text}`)
  const pitch = f.singing.flatMap((s) => s.pitch.spots.map((x) => `- ${s.name}, bar ${barOf(x.from)}: ${x.cents} cents${x.line ? `, "${x.line}"` : ''}`))
  return [
    `"${p.title}", ${p.bpm} bpm, ${p.key}.`,
    p.idea && `What they want it to be:\n${ideaText({ ...p.idea, sections: undefined })}`,
    `Sections in order:\n${sections.join('\n')}`,
    tracks.length && `Tracks:\n${tracks.join('\n')}`,
    `What Riff measured${f.mix ? '' : ' (only the arrangement and the words; the audio has not been measured)'}:\n${measured.join('\n')}`,
    pitch.length && `Off-pitch places as heard:\n${pitch.join('\n')}`,
    !f.singing.length && 'There is no recorded singing by them yet.',
    p.lyrics.trim() ? `Lyrics:\n${p.lyrics.trim()}` : 'There are no lyrics yet.'
  ].filter(Boolean).join('\n\n')
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
/** Marks out of ten are no use to anyone. */
const unscored = (s: string) => s.replace(/[^.!?]*\b\d+(\.\d+)?\s*(\/|out of)\s*(10|ten)\b[^.!?]*[.!?]?/gi, '').trim()

/** Turn the model's fix into one of ours, if it points at something that exists. */
function readFix(raw: unknown, p: Project, names: Names): Fix | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const target = text(r.target, 20)
  const track = names.tracks[Number(/^T(\d+)$/i.exec(target)?.[1] ?? 0) - 1]
  const place = names.sections.find((s) => s.name === target.toUpperCase())
  const [amount, option] = [r.amount, text(r.option, 20).toLowerCase()]
  return checkFix({
    do: r.action, db: amount, ms: amount, bars: amount, id: track, lane: track, slot: place?.slot, after: place?.slot, section: place?.section,
    band: option, preset: option, kind: option, how: option, lines: r.lines
  }, p)
}

export function normalizeReview(raw: Record<string, unknown>, p: Project): Review {
  const names = namesIn(p)
  const total = totalSteps(p)
  const points = (Array.isArray(raw.points) ? raw.points : []).flatMap((x): ReviewPoint[] => {
    const r = (x ?? {}) as Record<string, unknown>
    const [title, body] = [unscored(text(r.title, 120)), unscored(text(r.text, 900))]
    if (!title && !body) return []
    const place = names.sections.find((s) => s.name === text(r.where, 10).toUpperCase())
    const bar = typeof r.bar === 'number' && r.bar >= 1 ? (Math.round(r.bar) - 1) * STEPS_PER_BAR : -1
    const at = bar >= 0 && bar < total ? bar : place?.from
    const fix = readFix(r.fix, p, names)
    return [{ title: title || body.split(/(?<=[.!?])\s/)[0], text: body, ...(at !== undefined ? { at } : {}), ...(fix ? { fix } : {}) }]
  })
  return {
    message: unscored(text(raw.message, 600)),
    works: (Array.isArray(raw.works) ? raw.works : []).map((w) => unscored(text(w, 400))).filter(Boolean).slice(0, 4),
    points: points.slice(0, 6)
  }
}

export async function reviewSong(ai: AiContext, req: ReviewSongRequest): Promise<ReviewSongResult> {
  const res = await callJson(ai, {
    system: SYSTEM, messages: [{ role: 'user', content: `${describeForReview(req.project, req.facts)}\n\nGive me your feedback on this song.` }],
    schema: SCHEMA, effort: 'medium', tooLongMessage: 'The feedback was too long to finish. Try again.'
  })
  if (!res.ok) return res
  const review = normalizeReview(res.data, req.project)
  return review.points.length || review.works.length ? { ok: true, review } : { ok: false, error: 'No feedback came back. Try again.' }
}
