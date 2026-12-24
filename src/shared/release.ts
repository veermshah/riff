import { clamp, num } from './song'

// What stores and distributors ask about a song. Saved with the song, except
// for legal names (`People`): those are kept apart, on this computer only,
// because a song can be synced, shared as a file or read by an AI.

export const DISTRIBUTORS = ['routenote', 'soundon'] as const
export type DistributorId = (typeof DISTRIBUTORS)[number]

export const RELEASE_STATUSES = ['draft', 'sent', 'review', 'returned', 'live'] as const
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number]

/** Where a finished song can be heard or managed. */
export const LINKS = ['spotify', 'apple', 'youtubeMusic', 'soundcloud'] as const
export type LinkId = (typeof LINKS)[number]

/** What the person says was made with AI; null until they have said. Riff suggests, they decide. */
export interface AiAnswers {
  music: boolean | null
  vocals: boolean | null
  lyrics: boolean | null
  /** Names of the AI tools, for a distributor that asks. */
  tools: string
}

export interface UploadedVideo {
  id: string
  title: string
  /** When it was uploaded, ms. */
  at: number
}

export interface ReleaseInfo {
  artist: string
  /** "Acoustic", "Live": only when there is another version of the song. */
  version: string
  /** Other artists who perform on it. */
  guests: string[]
  genre: string
  /** One of LANGUAGES, by code. */
  language: string
  /** Nobody sings or speaks in it. */
  instrumental: boolean
  /** Not decided yet when null. */
  explicit: boolean | null
  /** Year for the copyright lines; this year when null. */
  year: number | null
  /** YYYY-MM-DD, or empty. */
  date: string
  isrc: string
  upc: string
  ai: AiAnswers | null
  distributor: DistributorId
  status: ReleaseStatus
  /** Ticked steps of the distributor's checklist. */
  done: string[]
  links: Partial<Record<LinkId, string>>
  /** The artist's own page on Spotify. */
  spotifyArtist: string
  videos: UploadedVideo[]
  /** What the person wrote for YouTube; Riff's own suggestion when null. */
  video: { title: string; text: string; tags: string } | null
  /** Is it made for children? YouTube has to be told. */
  forKids: boolean | null
}

/** Legal names. Never part of the song: see the top of this file. */
export interface Writer {
  name: string
  words: boolean
  music: boolean
}
export interface People {
  writers: Writer[]
  producers: string[]
  /** Who owns the song and the recording, for the © and ℗ lines. */
  owner: string
}

export const NO_PEOPLE: People = { writers: [], producers: [], owner: '' }

// Genres most stores and distributors share. Classical and soundtrack are left
// out because they come with special rules for titles and credits.
export const GENRES = [
  'Afrobeats', 'Alternative', 'Ambient', 'Blues', "Children's music", 'Christian & gospel', 'Country', 'Dance', 'Electronic', 'Folk', 'Funk',
  'Hip-hop / rap', 'House', 'Indie', 'J-pop', 'Jazz', 'K-pop', 'Latin', 'Lo-fi', 'Metal', 'New age', 'Pop', 'Punk', 'R&B / soul', 'Reggae', 'Rock',
  'Singer-songwriter', 'Techno', 'World'
]

/** The languages RouteNote's form offers, with their codes. */
export const LANGUAGES: [code: string, name: string][] = [
  ['af', 'Afrikaans'], ['ar', 'Arabic'], ['bn', 'Bengali'], ['bg', 'Bulgarian'], ['yue', 'Cantonese'], ['ca', 'Catalan'], ['zh-Hans', 'Chinese (Simplified)'],
  ['zh-Hant', 'Chinese (Traditional)'], ['hr', 'Croatian'], ['cs', 'Czech'], ['da', 'Danish'], ['nl', 'Dutch'], ['en', 'English'], ['et', 'Estonian'],
  ['fi', 'Finnish'], ['fr', 'French'], ['de', 'German'], ['el', 'Greek'], ['ht', 'Haitian'], ['he', 'Hebrew'], ['hi', 'Hindi'], ['hu', 'Hungarian'],
  ['is', 'Icelandic'], ['id', 'Indonesian'], ['ga', 'Irish'], ['it', 'Italian'], ['ja', 'Japanese'], ['kk', 'Kazakh'], ['ko', 'Korean'], ['lo', 'Lao'],
  ['la', 'Latin'], ['lv', 'Latvian'], ['lt', 'Lithuanian'], ['ms', 'Malay'], ['no', 'Norwegian'], ['fa', 'Persian'], ['pl', 'Polish'], ['pt', 'Portuguese'],
  ['pa', 'Punjabi'], ['ro', 'Romanian'], ['ru', 'Russian'], ['sa', 'Sanskrit'], ['sk', 'Slovak'], ['sl', 'Slovenian'], ['es', 'Spanish'],
  ['es-419', 'Spanish (Latin America)'], ['sv', 'Swedish'], ['tl', 'Tagalog'], ['ta', 'Tamil'], ['te', 'Telugu'], ['th', 'Thai'], ['tr', 'Turkish'],
  ['uk', 'Ukrainian'], ['ur', 'Urdu'], ['vi', 'Vietnamese'], ['zu', 'Zulu']
]
export const languageName = (code: string) => LANGUAGES.find(([c]) => c === code)?.[1] ?? ''

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')
const texts = (v: unknown, count: number, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, count).map((x) => x.slice(0, max)) : [])
const pick = <T extends string>(v: unknown, from: readonly T[], fallback: T) => (from.includes(v as T) ? (v as T) : fallback)

/** A link we would open, or nothing. Songs come from files other people made. */
export function httpsUrl(v: unknown): string {
  if (typeof v !== 'string' || v.length > 500) return ''
  try {
    const u = new URL(v.trim())
    return u.protocol === 'https:' ? u.href : ''
  } catch {
    return ''
  }
}

export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().startsWith(s)

const yesNo = (v: unknown) => (typeof v === 'boolean' ? v : null)
const YT_ID = /^[\w-]{6,20}$/

export function normalizeRelease(raw: unknown): ReleaseInfo {
  const r = (raw ?? {}) as Record<string, unknown>
  const a = r.ai && typeof r.ai === 'object' ? (r.ai as Record<string, unknown>) : null
  const links = (r.links && typeof r.links === 'object' ? r.links : {}) as Record<string, unknown>
  const videos = (Array.isArray(r.videos) ? r.videos : []).filter((v) => v && typeof v === 'object' && YT_ID.test(String((v as UploadedVideo).id)))
  const v = r.video && typeof r.video === 'object' ? (r.video as Record<string, unknown>) : null
  const year = num(r.year, 0)
  return {
    artist: text(r.artist, 120),
    version: text(r.version, 60),
    guests: texts(r.guests, 8, 120),
    genre: pick(r.genre, GENRES, ''),
    language: pick(r.language, LANGUAGES.map(([c]) => c), ''),
    instrumental: r.instrumental === true,
    explicit: yesNo(r.explicit),
    year: year ? clamp(Math.round(year), 1900, 2200) : null,
    date: isDate(r.date) ? r.date : '',
    isrc: text(r.isrc, 20),
    upc: text(r.upc, 20),
    ai: a ? { music: yesNo(a.music), vocals: yesNo(a.vocals), lyrics: yesNo(a.lyrics), tools: text(a.tools, 400) } : null,
    distributor: pick(r.distributor, DISTRIBUTORS, 'routenote'),
    status: pick(r.status, RELEASE_STATUSES, 'draft'),
    done: texts(r.done, 60, 40),
    links: Object.fromEntries(LINKS.flatMap((k) => (httpsUrl(links[k]) ? [[k, httpsUrl(links[k])]] : []))),
    spotifyArtist: httpsUrl(r.spotifyArtist),
    videos: videos.slice(-30).map((v) => ({ id: String((v as UploadedVideo).id), title: text((v as UploadedVideo).title, 120), at: num((v as UploadedVideo).at, 0) })),
    video: v ? { title: text(v.title, 200), text: text(v.text, 6000), tags: text(v.tags, 1000) } : null,
    forKids: yesNo(r.forKids)
  }
}

export function normalizePeople(raw: unknown): People {
  const r = (raw ?? {}) as Record<string, unknown>
  const writers = (Array.isArray(r.writers) ? r.writers : []).filter((w) => w && typeof w === 'object').slice(0, 20) as Record<string, unknown>[]
  return {
    writers: writers.map((w) => ({ name: text(w.name, 120), words: w.words === true, music: w.music === true })),
    producers: texts(r.producers, 20, 120),
    owner: text(r.owner, 160)
  }
}

/** A copy of a song is a new recording: it needs its own codes, and nothing has been sent yet. */
export const freshRelease = (r: ReleaseInfo): ReleaseInfo => ({ ...r, isrc: '', upc: '', date: '', status: 'draft', done: [], links: {}, videos: [], video: null })

// ---------------------------------------------------------------------------
// Dates. Plain YYYY-MM-DD, worked out at noon UTC so no time zone can shift a day.
// ---------------------------------------------------------------------------

const DAY = 86_400_000
const at = (date: string) => Date.parse(`${date}T12:00:00Z`)
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export const addDays = (date: string, days: number) => iso(at(date) + days * DAY)

export function addWorkingDays(date: string, days: number): string {
  let t = at(date)
  for (let left = days; left > 0;) {
    t += DAY
    const day = new Date(t).getUTCDay()
    if (day !== 0 && day !== 6) left--
  }
  return iso(t)
}

/** That day if it is a Friday, or the next one. Most music comes out on Fridays. */
export const fridayFrom = (date: string) => addDays(date, (5 - new Date(at(date)).getUTCDay() + 7) % 7)

/** Today where the person is. */
export function today(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** Spotify's editors want a song at least this many days before it is out. */
export const PITCH_DAYS = 7

/** How long a distributor needs, from its own help pages (checked December 2026). */
export const LEAD: Record<DistributorId, { review: number; stores: number }> = {
  // 14 to 16 working days of review, then 7 to 14 days to reach every store.
  routenote: { review: 16, stores: 14 },
  // "Usually 7 business days"; asks for 4 weeks in case something has to be fixed.
  soundon: { review: 7, stores: 19 }
}

export interface DateAdvice {
  /** When stores should have the song if it is sent today. */
  inStores: string
  /** The first Friday that also leaves a week to pitch it. */
  suggested: string
  verdict: 'none' | 'past' | 'soon' | 'tight' | 'good'
}

export function dateAdvice(date: string, now: string, distributor: DistributorId): DateAdvice {
  const lead = LEAD[distributor]
  const inStores = addDays(addWorkingDays(now, lead.review), lead.stores)
  const suggested = fridayFrom(addDays(inStores, PITCH_DAYS))
  const verdict = !date ? 'none' : date < now ? 'past' : date < inStores ? 'soon' : date < addDays(inStores, PITCH_DAYS) ? 'tight' : 'good'
  return { inStores, suggested, verdict }
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** "A", "A & B", "A, B & C" */
export const joinNames = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`)

const clean = (names: string[]) => names.map((n) => n.trim()).filter(Boolean)

/** The title the way this distributor wants it: RouteNote needs guests in it, SoundOn refuses them there. */
export function storeTitle(title: string, r: ReleaseInfo, distributor: DistributorId): string {
  const guests = clean(r.guests)
  return guests.length && distributor === 'routenote' ? `${title.trim()} (feat. ${joinNames(guests)})` : title.trim()
}

/** "2026 Name", for the © and ℗ fields. */
export const rightsLine = (r: ReleaseInfo, people: People, now: string) => (people.owner.trim() ? `${r.year ?? now.slice(0, 4)} ${people.owner.trim()}` : '')

/** All three questions have an answer. */
export const aiAnswered = (ai: AiAnswers | null): ai is AiAnswers => !!ai && ai.music !== null && ai.vocals !== null && ai.lyrics !== null

/** One honest sentence per part, for a distributor or a video description. Only once everything is answered. */
export function aiText(ai: AiAnswers): string {
  const parts = [
    ai.music ? 'The music was made with AI tools.' : 'The music was made without AI.',
    ai.vocals ? 'The vocals are computer-generated.' : 'The vocals are sung by a real person.',
    ai.lyrics ? 'The lyrics were written with help from AI.' : 'The lyrics were written by a person.'
  ]
  return parts.join(' ') + (ai.tools.trim() && (ai.music || ai.vocals || ai.lyrics) ? ` Tools used: ${ai.tools.trim()}.` : '')
}

/** Codes come with and without dashes and spaces. */
export const isIsrc = (s: string) => /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(s.replace(/[\s-]/g, '').toUpperCase())
export const isUpc = (s: string) => /^\d{12,13}$/.test(s.replace(/[\s-]/g, ''))
export const isSpotifyArtist = (s: string) => /^https:\/\/open\.spotify\.com\/(intl-[a-z-]+\/)?artist\/[A-Za-z0-9]{10,40}/.test(s)
