import type { Project } from './project'

/** What the model was asked to do. */
export const AI_TASKS = ['follow', 'new', 'redo', 'extend', 'vocal'] as const
export type AiTask = (typeof AI_TASKS)[number]

/** How well generated music keeps the song's time: lined up, drifting away from it, or too loose to tell. */
export type Timing = 'on' | 'drifts' | 'unsure'

/** How a piece of audio was generated, kept for AI disclosures and for making more like it. */
export interface AiSource {
  engine: string
  prompt: string
  model?: string
  task?: AiTask
  /** Day it was made, YYYY-MM-DD. */
  date?: string
  /** Made on a hosted service instead of the musician's own computer. */
  host?: string
  /** The song's tempo when it was made; the audio doesn't follow later changes. */
  bpm?: number
  /** One instrument on its own instead of a whole band. */
  part?: string
  timing?: Timing
}

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

export function normalizeSource(raw: unknown): AiSource | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  const engine = text(r.engine, 60)
  if (!engine) return undefined
  const model = text(r.model, 80)
  const host = text(r.host, 60)
  const date = typeof r.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(r.date) ? r.date : undefined
  const part = text(r.part, 40)
  const bpm = typeof r.bpm === 'number' && r.bpm >= 20 && r.bpm <= 400 ? r.bpm : undefined
  const task = AI_TASKS.find((t) => t === r.task)
  const timing = (['on', 'drifts', 'unsure'] as const).find((t) => t === r.timing)
  return {
    engine, prompt: text(r.prompt, 2000) ?? '',
    ...(model ? { model } : {}), ...(task ? { task } : {}), ...(date ? { date } : {}), ...(host ? { host } : {}),
    ...(bpm ? { bpm } : {}), ...(part ? { part } : {}), ...(timing ? { timing } : {})
  }
}

/** Whether an AI had a hand in the notes and the words. Missing means nobody knows, as in songs from before this was kept. */
export interface AiCredits {
  notes?: boolean
  lyrics?: boolean
  /** Which AIs, by name. Left out when it was only Claude. */
  by?: string[]
}

export const NO_AI: AiCredits = { notes: false, lyrics: false }

export function normalizeCredits(raw: unknown): AiCredits | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  const known = (['notes', 'lyrics'] as const).filter((k) => typeof r[k] === 'boolean')
  const by = (Array.isArray(r.by) ? r.by : []).flatMap((x) => text(x, 40) ?? []).slice(0, 8)
  return known.length ? { ...Object.fromEntries(known.map((k) => [k, r[k]])), ...(by.length ? { by } : {}) } : undefined
}

/** Remember that an AI wrote notes or lyrics that are now in the song. */
export function creditAi(p: Project, what: 'notes' | 'lyrics', by = CLAUDE): Project {
  return p.ai?.[what] && writers(p.ai).includes(by) ? p : { ...p, ai: addCredits(p.ai, what, [by]) }
}

const CLAUDE = 'Claude'

/** The AIs that wrote notes or lyrics. */
export const writers = (ai?: AiCredits): string[] => (ai?.notes || ai?.lyrics ? ai.by ?? [CLAUDE] : [])

export function addCredits(ai: AiCredits | undefined, what: 'notes' | 'lyrics', by: string[]): AiCredits {
  const names = [...new Set([...writers(ai), ...by])]
  const { by: _old, ...rest } = ai ?? {}
  return { ...rest, [what]: true, ...(names.some((n) => n !== CLAUDE) ? { by: names } : {}) }
}

const hasNotes = (p: Project) => p.sections.some((s) => Object.values(s.notes).some((n) => n.length))

export interface AiUse {
  music: boolean
  vocals: boolean
  lyrics: boolean | 'unknown'
  tools: string[]
  /** The same in plain words. */
  text: string
}

const listed = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

/** Which parts of the finished song an AI made, for the questions stores ask at release. Only counts audio you can hear. */
export function aiUse(p: Project): AiUse {
  const heard = p.lanes.filter((l) => !l.muted).flatMap((l) => l.takes.filter((t) => l.clips.some((c) => c.take === t.id)))
  const generated = heard.filter((t) => t.source)
  const notes = hasNotes(p)
  const wroteNotes = notes && p.ai?.notes === true
  const sung = heard.filter((t) => t.kind === 'generated')
  const vocals = sung.length > 0
  const singer = sung.some((t) => t.singer) ? 'Kokoro' : "Riff's own"
  const lyrics = !p.lyrics.trim() ? false : p.ai?.lyrics ?? 'unknown'
  const tools = [...new Set([
    ...generated.map((t) => t.source!.engine),
    ...(wroteNotes || lyrics === true ? writers(p.ai) : []),
    ...(vocals ? [singer === 'Kokoro' ? singer : "Riff's computer voice"] : [])
  ])]

  const made = [
    ...(generated.length ? [`the backing music (${listed([...new Set(generated.map((t) => t.source!.engine))])})`] : []),
    ...(wroteNotes ? [`notes for the instruments (${listed(writers(p.ai))})`] : []),
    ...(lyrics === true ? [`some or all of the lyrics (${listed(writers(p.ai))})`] : []),
    ...(vocals ? [`a computer voice (${singer})`] : [])
  ]
  const doubt = [...(notes && p.ai?.notes === undefined ? ['the notes'] : []), ...(lyrics === 'unknown' ? ['the lyrics'] : [])]
  const text = [
    made.length ? `AI made ${listed(made)}.` : doubt.length ? '' : 'No AI-made parts that Riff knows of.',
    doubt.length ? `Riff has no record of whether AI helped with ${listed(doubt)}.` : ''
  ].filter(Boolean).join(' ')
  return { music: generated.length > 0 || wroteNotes, vocals, lyrics, tools, text }
}
