import type { Project } from './project'

// TEMPORARY. The real `aiUse()` comes with the backing music, in backing.ts, with
// this exact shape. When it is there, delete this file and change the imports.

export interface AiUse {
  music: boolean
  vocals: boolean
  lyrics: boolean | 'unknown'
  tools: string[]
  /** What Riff knows, in a sentence. */
  text: string
}

/** Which parts of what you hear were made by an AI. Your own singing never is, however much it is tuned. */
export function aiUse(p: Project): AiUse {
  const heard = p.lanes.filter((l) => !l.muted && l.volume > 0).flatMap((l) => l.takes.filter((t) => l.clips.some((c) => c.take === t.id)).map((take) => ({ lane: l.kind, take })))
  const generated = heard.filter((x) => x.take.source)
  // Parts the musician played themselves are locked; the rest is mostly written by the composer.
  const written = !p.bandMuted && p.parts.some((x) => !x.muted && !x.locked && p.sections.some((s) => s.notes[x.id]?.length))
  const vocals = heard.some((x) => x.lane === 'vocal' && (x.take.kind === 'generated' || x.take.source))
  const music = written || generated.some((x) => x.lane === 'music')
  const tools = [...new Set([...generated.map((x) => x.take.source!.engine), ...(written ? ['Claude'] : [])])]
  const text = [
    music ? 'AI helped make the music.' : 'Riff sees no AI in the music.',
    vocals ? 'Some of the vocals are computer-generated.' : 'The vocals are yours.'
  ].join(' ')
  return { music, vocals, lyrics: 'unknown', tools, text }
}
