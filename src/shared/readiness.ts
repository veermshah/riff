import type { AiUse } from './backing'
import { suggestExplicit } from './explicit'
import type { Loudness } from './loudness'
import type { Project } from './project'
import { aiAnswered, dateAdvice, isDate, type DistributorId, type People } from './release'

// Is this song ready to go to stores? Everything a distributor sends songs back
// for, checked before it is sent. The numbers come from the help pages linked
// in `source`, read in December 2026.

export interface AudioFacts {
  seconds: number
  loudness: Loudness
  /** Silence before the first and after the last sound, seconds. */
  silentStart: number
  silentEnd: number
  /** Places where the wave is cut off flat at full scale. */
  clipped: number
}

export interface CoverFacts {
  width: number
  height: number
  bytes: number
  /** Read from the file itself. */
  type: string
  /** The words that were printed on it; empty when left off. */
  title: string
  artist: string
}

export type Place = 'details' | 'ai' | 'cover' | 'write' | 'arrange' | 'record' | 'mix'

export interface ReadyItem {
  id: string
  state: 'ok' | 'fix' | 'think' | 'wait'
  title: string
  text: string
  go?: { to: Place; label: string }
  source?: string
}

export interface ReadyInput {
  project: Project
  people: People
  /** Null until the master has been made and measured. */
  audio: AudioFacts | null
  cover: CoverFacts | null
  ai: AiUse
  /** Takes whose sound isn't on this computer. */
  missing: ReadonlySet<string>
  now: string
}

const SPOTIFY = 'https://support.spotify.com/us/artists/article'
export const SOURCES = {
  loudness: `${SPOTIFY}/loudness-normalization/`,
  streams: `${SPOTIFY}/how-your-streams-are-counted/`,
  earning: `${SPOTIFY}/track-monetization-eligibility/`,
  pitch: `${SPOTIFY}/pitching-music-and-videos-to-playlist-editors/`,
  aiCredits: `${SPOTIFY}/ai-credits/`,
  aiPersona: `${SPOTIFY}/ai-personas/`,
  routenoteCover: 'https://support.routenote.com/kb-article/what-are-the-album-artwork-requirements/',
  routenoteGuide: 'https://support.routenote.com/kb-article/routenote-style-guide/',
  routenoteAi: 'https://support.routenote.com/kb-article/can-i-upload-ai-releases/',
  routenoteTime: 'https://support.routenote.com/kb-article/how-long-will-i-be-waiting-for-my-release-to-go-live/',
  soundonRelease: 'https://www.soundon.global/knowledge/faq?group=releasing-music',
  soundonRules: 'https://www.soundon.global/knowledge/faq?group=moderation-guidelines',
  youtubeAi: 'https://support.google.com/youtube/answer/14328491'
}

const SILENT = 10 ** (-60 / 20)

/** Lengths, silence and flat tops of a finished master. */
export function audioFacts(channels: Float32Array[], sampleRate: number, loudness: Loudness): AudioFacts {
  const n = channels[0]?.length ?? 0
  let first = n
  let last = -1
  let clipped = 0
  for (const x of channels) {
    let i = 0
    while (i < n && Math.abs(x[i]) < SILENT) i++
    if (i < first) first = i
    let j = n - 1
    while (j >= 0 && Math.abs(x[j]) < SILENT) j--
    if (j > last) last = j
    // Three samples in a row at the ceiling is a wave that wanted to go higher.
    let run = 0
    for (let k = i; k <= j; k++) {
      if (Math.abs(x[k]) >= 0.9995) {
        if (++run === 3) clipped++
      } else run = 0
    }
  }
  const quiet = last < 0
  return { seconds: n / sampleRate, loudness, silentStart: quiet ? n / sampleRate : first / sampleRate, silentEnd: quiet ? n / sampleRate : (n - 1 - last) / sampleRate, clipped }
}

const db = (v: number) => `${v.toFixed(1).replace('-', '−')}`
const mins = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`

/** Anything in a title that stores send back, in words for the singer; null when it is fine. */
export function titleProblem(title: string, artist: string, distributor: DistributorId): { state: 'fix' | 'think'; text: string } | null {
  const t = title.trim()
  const fix = (text: string) => ({ state: 'fix' as const, text })
  const think = (text: string) => ({ state: 'think' as const, text })
  if (!t || /^untitled$/i.test(t)) return fix('Give the song a name.')
  if (/\b(feat|ft|featuring)\b\.?/i.test(t)) return fix('Take the guest’s name out of the title and add them under “Guest artists”. Riff then writes the title the way your distributor wants it.')
  if (/\b(prod(uced)?\.?\s+by|prod\.)/i.test(t)) return fix('Take the producer out of the title. They have their own field.')
  if (/type beat|in the style of|style of\b|tribute to|made famous by|as sung by|inspired by/i.test(t)) return fix('Don’t name other artists in the title. Stores treat that as misleading and take the song down.')
  if (/\b(explicit|clean) version\b|\((explicit|clean)\)/i.test(t)) return fix('Leave “explicit” or “clean” out of the title. That goes in its own field.')
  if (/https?:|www\.|\.com\b|[@#]\w/i.test(t)) return fix('No web addresses, @names or #tags in a title.')
  if (/\p{Extended_Pictographic}|[|_~^*<>{}\\]/u.test(t)) return fix('Take out emoji and symbols. Stores refuse them.')
  if (/^(track|song|beat|instrumental|demo|loop|new song)\s*\d*$/i.test(t)) return fix('That title is too general for stores. Give it a real name.')
  if (artist.trim().length > 2 && t.toLowerCase().includes(artist.trim().toLowerCase())) return fix('Take your own name out of the title. It is shown next to it anyway.')
  if (/\bremix\b|\bcover\b|\bsample\b/i.test(t)) return think('Is this a version of somebody else’s song? Then you need a licence before a store may sell it.')
  if (distributor === 'routenote' && t.split(/\s+/).length > 12) return fix('RouteNote takes titles of up to 12 words.')
  const letters = t.replace(/[^\p{L}]/gu, '')
  if (letters.length > 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return think('Stores usually want normal capitals: “Late Night”, not “LATE NIGHT”.')
  if (letters.length > 3 && letters === letters.toLowerCase() && letters !== letters.toUpperCase()) return think('Stores usually want capitals in a title, unless small letters are your style on every release.')
  return null
}

const fullName = (n: string) => n.trim().split(/\s+/).length > 1

export function readiness(input: ReadyInput): ReadyItem[] {
  const { project: p, people, audio, cover, ai, missing, now } = input
  const r = p.release
  const soundon = r.distributor === 'soundon'
  const items: ReadyItem[] = []
  const add = (id: string, state: ReadyItem['state'], title: string, text: string, go?: ReadyItem['go'], source?: string) => items.push({ id, state, title, text, ...(go ? { go } : {}), ...(source ? { source } : {}) })
  const waiting = 'Riff checks this once it has listened to the finished song.'
  const toMix = { to: 'mix' as const, label: 'Open the mix' }
  const toArrange = { to: 'arrange' as const, label: 'Change the arrangement' }

  // -- The sound ----------------------------------------------------------------
  if (!audio) {
    add('length', 'wait', 'Length', waiting)
    add('loudness', 'wait', 'Loudness', waiting)
    add('peaks', 'wait', 'Peaks', waiting)
    add('silence', 'wait', 'Silence', waiting)
  } else {
    const s = audio.seconds
    if (s < 30) add('length', 'fix', 'Length', `${mins(s)} is too short. A play on Spotify only counts after 30 seconds.`, toArrange, SOURCES.streams)
    else if (s < 60 && soundon) add('length', 'fix', 'Length', `${mins(s)} is too short for SoundOn, which refuses songs under a minute.`, toArrange, SOURCES.soundonRules)
    else if (s < 60) add('length', 'think', 'Length', `${mins(s)} is allowed, but short. Listeners have to stay for 30 seconds of it before a play counts.`, toArrange, SOURCES.streams)
    else if (s > 600) add('length', 'think', 'Length', `${mins(s)} is long for one song. Could it be two?`, toArrange)
    else add('length', 'ok', 'Length', `${mins(s)}.`)

    const { integrated: lufs, truePeak: peak } = audio.loudness
    if (lufs === -Infinity) add('loudness', 'fix', 'Loudness', 'The song is silent. Check what is muted.', toMix)
    else if (lufs < -16) add('loudness', 'think', 'Loudness', `${db(lufs)} LUFS, which is quieter than most songs. Spotify plays at −14 and only turns a song up as far as its peaks allow.`, toMix, SOURCES.loudness)
    else if (lufs > -13.5 && peak > -1.9) add('loudness', 'think', 'Loudness', `${db(lufs)} LUFS. Spotify turns that down to −14, and wants peaks under −2 dB in songs this loud. Aim for −14.`, toMix, SOURCES.loudness)
    else add('loudness', 'ok', 'Loudness', `${db(lufs)} LUFS. Spotify plays songs at −14.`, undefined, SOURCES.loudness)

    // A limiter set to −1 can read a hair above it.
    if (audio.clipped) add('peaks', 'fix', 'Peaks', `The sound is cut off flat in ${audio.clipped === 1 ? 'one place' : `${audio.clipped} places`}, which people hear as crackle. Turn the song down a little.`, toMix)
    else if (peak > 0) add('peaks', 'fix', 'Peaks', `Peaks reach ${db(peak)} dB, above what a file can hold. They will distort.`, toMix, SOURCES.loudness)
    else if (peak > -0.9) add('peaks', 'think', 'Peaks', `Peaks reach ${db(peak)} dB. Keep them under −1 so they survive being turned into a stream.`, toMix, SOURCES.loudness)
    else add('peaks', 'ok', 'Peaks', `The loudest moment is ${db(peak)} dB, with room to spare.`)

    const most = Math.max(audio.silentStart, audio.silentEnd)
    const where = `There are ${Math.round(most)} seconds of silence at the ${audio.silentStart > audio.silentEnd ? 'start' : 'end'}.`
    if (most > 5 && soundon) add('silence', 'fix', 'Silence', `${where} SoundOn refuses more than 5.`, toArrange, SOURCES.soundonRules)
    else if (most > 5) add('silence', 'think', 'Silence', `${where} Is that meant to be there?`, toArrange)
    else if (audio.silentStart > 1.5) add('silence', 'think', 'Silence', `The song starts after ${audio.silentStart.toFixed(1)} seconds of silence. Many people skip before that.`, toArrange)
    else add('silence', 'ok', 'Silence', 'It starts and stops where it should.')
  }

  // -- The singing --------------------------------------------------------------
  const vocals = p.lanes.filter((l) => l.kind === 'vocal')
  const heard = vocals.filter((l) => l.clips.length && !l.muted && l.volume > 0)
  const lost = p.lanes.filter((l) => !l.muted && l.clips.some((c) => missing.has(c.take)))
  const toRecord = { to: 'record' as const, label: 'Go to Record' }
  const kindsOf = (lanes: typeof vocals) => new Set(lanes.flatMap((l) => l.takes.filter((t) => l.clips.some((c) => c.take === t.id)).map((t) => t.kind)))
  if (lost.length) add('vocals', 'fix', 'Vocals', `The recording for “${lost[0].name}” isn’t on this computer, so it would be silent.`, toRecord)
  else if (r.instrumental) add('vocals', heard.length ? 'think' : 'ok', 'Vocals', heard.length ? 'You said this is an instrumental, but there is a voice in it.' : 'An instrumental: nobody sings.', heard.length ? { to: 'details', label: 'Change that' } : undefined)
  else if (!heard.length && vocals.some((l) => l.clips.length)) add('vocals', 'fix', 'Vocals', 'Your vocals are muted, so nobody would hear them.', toRecord)
  // Singing recorded somewhere else arrives as an imported track, and Riff can't tell it from a backing track.
  else if (!heard.length && p.lanes.some((l) => l.kind === 'music' && !l.muted && l.takes.some((t) => t.kind === 'imported' && !t.source && l.clips.some((c) => c.take === t.id)))) add('vocals', 'think', 'Vocals', 'Nothing was sung in Riff. That is fine if the audio you imported has your voice on it.', toRecord)
  else if (!heard.length) add('vocals', 'fix', 'Vocals', 'Nobody sings on it yet. Record your voice, or say in the details that it is an instrumental.', toRecord)
  else if (kindsOf(heard).has('generated') && kindsOf(heard).has('recorded')) add('vocals', 'think', 'Vocals', 'The computer’s guide voice still sings along with you. Mute it unless you want it there.', toRecord)
  else if (kindsOf(heard).has('generated')) add('vocals', 'think', 'Vocals', 'Only the computer’s guide voice sings. Record your own before you release it.', toRecord)
  else add('vocals', 'ok', 'Vocals', heard.length === 1 ? 'Your voice is in the song.' : `${heard.length} vocal tracks are in the song.`)

  const imported = p.lanes.filter((l) => !l.muted && l.takes.some((t) => t.kind === 'imported' && !t.source && l.clips.some((c) => c.take === t.id)))
  if (imported.length) add('rights', 'think', 'Imported audio', `You imported “${imported[0].name}”. Make sure you made it or have a licence to sell it.`, toRecord)

  // -- The words around it --------------------------------------------------------
  const toDetails = { to: 'details' as const, label: 'Open the details' }
  const wrong = titleProblem(p.title, r.artist, r.distributor)
  if (wrong) add('title', wrong.state, 'Title', wrong.text, toDetails, soundon ? SOURCES.soundonRules : SOURCES.routenoteGuide)
  else add('title', 'ok', 'Title', `“${p.title.trim()}”`)

  const gaps = [
    !r.artist.trim() && 'artist name', !r.genre && 'genre', !r.instrumental && !r.language && 'language',
    !people.writers.some((w) => w.music && w.name.trim()) && 'who wrote the music',
    !r.instrumental && !people.writers.some((w) => w.words && w.name.trim()) && 'who wrote the words',
    !people.owner.trim() && 'who owns the song'
  ].filter((x): x is string => !!x)
  const short = people.writers.filter((w) => w.name.trim() && !fullName(w.name))
  if (gaps.length) add('details', 'fix', 'Details', `Still missing: ${gaps.join(', ')}.`, toDetails)
  else if (short.length) add('details', 'think', 'Details', `Songwriters need a first and last name, or they can’t be paid. “${short[0].name.trim()}” is only one word.`, toDetails)
  else add('details', 'ok', 'Details', 'Everything a distributor asks for is filled in.')

  if (!r.instrumental || r.explicit !== null) {
    const says = suggestExplicit(p.lyrics)
    if (r.explicit === null) add('explicit', 'fix', 'Explicit or not', 'Decide if the lyrics are explicit. Every store asks.', toDetails)
    else if (!r.explicit && says === 'yes') add('explicit', 'think', 'Explicit or not', 'You said it isn’t explicit, but there is swearing in the lyrics. Stores can pull a song for that.', toDetails)
    else add('explicit', 'ok', 'Explicit or not', r.explicit ? 'Marked as explicit.' : 'Marked as not explicit.')
  }

  const lead = dateAdvice(isDate(r.date) ? r.date : '', now, r.distributor)
  if (lead.verdict === 'none') add('date', 'fix', 'Release date', 'Choose the day it comes out.', toDetails)
  else if (r.status !== 'draft') add('date', 'ok', 'Release date', `Coming out on ${r.date}.`)
  else if (lead.verdict === 'past') add('date', 'fix', 'Release date', 'That day has already been.', toDetails)
  else if (lead.verdict === 'soon') add('date', 'think', 'Release date', `Stores may not have it by then. Sent today, it can take until ${lead.inStores}.`, toDetails, soundon ? SOURCES.soundonRelease : SOURCES.routenoteTime)
  else if (lead.verdict === 'tight') add('date', 'think', 'Release date', 'In time for stores, but too late to pitch it to Spotify’s playlist editors. They want it a week before.', toDetails, SOURCES.pitch)
  else add('date', 'ok', 'Release date', 'Enough time for stores and for a playlist pitch.', undefined, SOURCES.pitch)

  // -- The cover ------------------------------------------------------------------
  const toCover = { to: 'cover' as const, label: 'Open the cover' }
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  if (!cover) add('cover', 'fix', 'Cover', 'Every release needs one.', toCover)
  else if (cover.width !== 3000 || cover.height !== 3000) add('cover', 'fix', 'Cover', `It is ${cover.width} × ${cover.height}. Distributors want 3000 × 3000.`, toCover, SOURCES.routenoteCover)
  else if (cover.type !== 'image/jpeg') add('cover', 'fix', 'Cover', 'It has to be a JPG picture.', toCover, SOURCES.routenoteCover)
  else if (cover.bytes >= (soundon ? 10e6 : 25e6)) add('cover', 'fix', 'Cover', `The file is ${(cover.bytes / 1e6).toFixed(0)} MB. ${soundon ? 'SoundOn takes less than 10.' : 'RouteNote takes less than 25.'}`, toCover, soundon ? SOURCES.soundonRules : SOURCES.routenoteCover)
  else if ((cover.title && !same(cover.title, p.title)) || (cover.artist && !same(cover.artist, r.artist))) add('cover', 'fix', 'Cover', 'The words on it no longer match your title and artist name. Stores send that back.', toCover, SOURCES.soundonRules)
  else add('cover', 'ok', 'Cover', `3000 × 3000 JPG, ${(cover.bytes / 1e6).toFixed(1)} MB.`)

  // -- AI --------------------------------------------------------------------------
  const toAi = { to: 'ai' as const, label: 'Answer the AI questions' }
  if (!aiAnswered(r.ai)) add('ai', 'fix', 'Made with AI', 'Say which parts AI made. YouTube requires it for AI music, and distributors ask.', toAi, SOURCES.youtubeAi)
  else if ((ai.music && !r.ai.music) || (ai.vocals && !r.ai.vocals)) add('ai', 'think', 'Made with AI', `You said no AI ${ai.music && !r.ai.music ? 'music' : 'vocals'}, but Riff thinks there is some in the song.`, toAi, SOURCES.youtubeAi)
  else add('ai', 'ok', 'Made with AI', r.ai.music || r.ai.vocals || r.ai.lyrics ? 'You have said what AI made.' : 'You said no AI was used.')

  return items
}

/** Ready when nothing has to be fixed and nothing is still being checked. */
export const isReady = (items: ReadyItem[]) => items.every((i) => i.state === 'ok' || i.state === 'think')
