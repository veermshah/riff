import { once, type Source } from './sources'

// Real facts about the music a musician names, looked up on the web before
// anything is written: tempo, key, chords, form and how it is played. A memory
// of an artist is vague; "76 bpm, G minor, Eb Bb F Gm" is something to work with.
// The musician sees what was found and where.

export interface KnownSong {
  title: string
  artist: string
  /** 0 when nobody says. */
  bpm: number
  key: string
  /** As chord names or degrees, section by section. */
  chords: string
  /** Form, groove, sounds: whatever else is known. */
  notes: string
}

export interface Study {
  /** Who or what was looked up, as the musician would say it. */
  about: string
  songs: KnownSong[]
  /** What these songs have in common. */
  habits: string[]
  sources: Source[]
}

const line = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max) : '')
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** Trust nothing: it comes from the web by way of an AI. */
export function normalizeStudy(raw: unknown): Study | undefined {
  const r = (raw ?? {}) as Record<string, unknown>
  const songs = list(r.songs).slice(0, 8).flatMap((x) => {
    const s = (x ?? {}) as Record<string, unknown>
    const title = line(s.title, 100)
    const bpm = typeof s.bpm === 'number' && s.bpm >= 30 && s.bpm <= 250 ? Math.round(s.bpm * 10) / 10 : 0
    const song = { title, artist: line(s.artist, 80), bpm, key: line(s.key, 40), chords: line(s.chords, 300), notes: line(s.notes, 400) }
    return title && (bpm || song.key || song.chords || song.notes) ? [song] : []
  })
  const habits = list(r.habits).slice(0, 10).map((h) => line(h, 260)).filter(Boolean)
  const sources = once(list(r.sources).slice(0, 30).map((x) => (typeof x === 'string' ? { url: x, title: '' } : { url: line((x as Source | null)?.url, 500), title: line((x as Source | null)?.title, 120) }))).slice(0, 12)
  return songs.length || habits.length ? { about: line(r.about, 80), songs, habits, sources } : undefined
}

/** For whoever writes the song. */
export const studyText = (s: Study): string => `What I looked up about ${s.about || 'the music I named'}, from the web. It is reference material: sources can be wrong or disagree, so use what fits together.
${s.songs.map((x) => `- "${x.title}"${x.artist ? ` by ${x.artist}` : ''}: ${[x.bpm && `${x.bpm} bpm`, x.key, x.chords, x.notes].filter(Boolean).join('; ')}`).join('\n')}${s.habits.length ? `\nWhat these songs share:\n${s.habits.map((h) => `- ${h}`).join('\n')}` : ''}
Work from the ranges and habits: the tempo area, the kinds of progression and chord colours, the form, how parts are played. Don't rebuild one of these songs: its progression, tempo and key never come together in the new one.`
