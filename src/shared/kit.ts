import { safeName } from './files'
import type { Project } from './project'
import { SOURCES } from './readiness'
import { aiText, languageName, storeTitle, type DistributorId, type People } from './release'

// Everything for a distributor's form, in the order the form asks for it.
// RouteNote's order is from its own upload guide; SoundOn has no public one,
// so its fields follow its rules pages. Read in December 2026.

export interface Distributor {
  id: DistributorId
  name: string
  plan: string
  /** What you keep of the streaming income. */
  keeps: string
  about: string
  login: string
  pricing: string
  audio: { format: 'flac16' | 'wav24'; label: string; ext: string }
  sources: [name: string, url: string][]
}

export const DISTRIBUTOR: Record<DistributorId, Distributor> = {
  routenote: {
    id: 'routenote', name: 'RouteNote', plan: 'Free', keeps: '85%',
    about: 'Takes music made with AI tools, under conditions. Slower: its team is busy.',
    login: 'https://www.routenote.com/rn/login', pricing: 'https://routenote.com/pricing',
    audio: { format: 'flac16', label: 'FLAC, 16-bit, 44.1 kHz', ext: 'flac' },
    sources: [
      ['Its rules', SOURCES.routenoteGuide], ['Sound files', 'https://support.routenote.com/kb-article/what-are-the-audio-file-requirements/'],
      ['Covers', SOURCES.routenoteCover], ['AI', SOURCES.routenoteAi], ['How long it takes', SOURCES.routenoteTime]
    ]
  },
  soundon: {
    id: 'soundon', name: 'SoundOn', plan: 'Lite', keeps: '90%',
    about: 'From TikTok. Quicker. Riff found no public rules about AI, so ask them before you send AI music.',
    login: 'https://www.soundon.global/login', pricing: 'https://www.soundon.global/pricing?lang=en',
    audio: { format: 'wav24', label: 'WAV, 24-bit, 44.1 kHz', ext: 'wav' },
    sources: [['Its rules', SOURCES.soundonRules], ['How to release', SOURCES.soundonRelease]]
  }
}

export interface KitField {
  label: string
  /** What to fill in; empty when the note says it all. */
  value: string
  note?: string
}
export interface KitStep {
  id: string
  title: string
  text?: string
  fields: KitField[]
}

const names = (list: string[]) => list.map((n) => n.trim()).filter(Boolean).join(', ')

/** Pages of the tools Riff works with, for when a distributor asks where the music comes from. */
const TOOL_LINKS: [RegExp, string][] = [[/ACE-Step/i, 'https://github.com/ace-step/ACE-Step-1.5'], [/Claude/i, 'https://claude.ai'], [/ChatGPT/i, 'https://chatgpt.com']]
export const toolLinks = (tools: string) => TOOL_LINKS.filter(([re]) => re.test(tools)).map(([, url]) => url)

export interface KitFacts {
  title: string
  artist: string
  guests: string
  composers: string
  lyricists: string
  producers: string
  explicit: string
  language: string
  usesAi: boolean
}

export function kitFacts(p: Project, people: People): KitFacts {
  const r = p.release
  return {
    title: storeTitle(p.title, r, r.distributor),
    artist: r.artist.trim(), guests: names(r.guests),
    composers: names(people.writers.filter((w) => w.music).map((w) => w.name)),
    lyricists: r.instrumental ? '' : names(people.writers.filter((w) => w.words).map((w) => w.name)),
    producers: names(people.producers),
    explicit: r.explicit ? 'Explicit' : 'Not explicit',
    language: r.instrumental ? 'No words' : languageName(r.language),
    usesAi: !!r.ai && (r.ai.music === true || r.ai.vocals === true || r.ai.lyrics === true)
  }
}

export function kitSteps(p: Project, people: People, now: string): KitStep[] {
  const r = p.release
  const f = kitFacts(p, people)
  const d = DISTRIBUTOR[r.distributor]
  const year = String(r.year ?? now.slice(0, 4))
  const owner = people.owner.trim()
  const [sound, cover] = kitFiles(p)
  const optional = (label: string, value: string, note?: string): KitField[] => (value ? [{ label, value, ...(note ? { note } : {}) }] : [])
  const code = (label: string, value: string) => ({ label, value, note: value ? undefined : 'Leave it empty. You get one for free.' })
  const spotify = r.spotifyArtist ? { label: 'Your page on Spotify', value: r.spotifyArtist, note: 'Choose this one when the form looks for your name.' } : { label: 'Your page on Spotify', value: '', note: 'Is this your first song? Then choose that none of the artists it finds are you.' }

  if (r.distributor === 'soundon') {
    return [
      { id: 'login', title: 'Make a free account or log in', text: 'Choose the Lite plan. It costs nothing.', fields: [] },
      {
        id: 'release', title: 'Start a new release and fill in the song', text: 'The form may ask in another order.', fields: [
          { label: 'Title', value: f.title }, ...optional('Version', r.version), { label: 'Primary artist', value: f.artist }, spotify,
          ...optional('Featured artist', f.guests, 'Here, and not in the title.'), { label: 'Genre', value: r.genre }, { label: 'Language', value: f.language },
          { label: 'Release date', value: r.date }, code('UPC', r.upc)
        ]
      },
      {
        id: 'track', title: 'Add the sound', fields: [
          { label: 'File', value: sound }, { label: 'Composer', value: f.composers }, ...optional('Lyricist', f.lyricists), ...optional('Producer', f.producers),
          { label: 'Explicit', value: f.explicit }, code('ISRC', r.isrc), { label: '© line', value: owner && `${year} ${owner}` }, { label: '℗ line', value: owner && `${year} ${owner}` }
        ]
      },
      { id: 'artwork', title: 'Add the cover', fields: [{ label: 'File', value: cover }] },
      { id: 'stores', title: 'Choose the stores', text: 'Leave all of them on, unless you want to put the song on SoundCloud yourself. Then switch SoundCloud off here, or it will be there twice.', fields: [] },
      { id: 'send', title: 'Read it through and send it', text: 'Check every name for typing mistakes. Then tell Riff that you sent it.', fields: [] }
    ]
  }
  return [
    { id: 'login', title: 'Make a free account or log in', text: 'Then choose Distribution and “Create New Release”.', fields: [] },
    { id: 'start', title: 'Name the release', text: 'Press “Create Release” when both are filled in.', fields: [code('UPC', r.upc), { label: 'Release title', value: f.title }] },
    {
      id: 'album', title: 'Album Details', text: 'A single is an album with one song here.', fields: [
        { label: 'Language', value: f.language }, ...optional('Album version', r.version), { label: 'Artist name', value: f.artist, note: 'As primary artist.' }, spotify,
        ...optional('Add artist', f.guests, 'As featuring artist. The title already names them.'),
        { label: 'Composers', value: f.composers }, ...(f.lyricists ? [{ label: 'Lyricist', value: f.lyricists, note: 'Tick “Yes” for lyrics first.' }] : []),
        { label: 'Primary genre', value: r.genre, note: 'Choose the nearest one if it isn’t in the list.' },
        { label: 'Composition copyright (C line)', value: owner }, { label: 'Sound recording copyright (P line)', value: owner, note: `If it asks for a year: ${year}.` },
        { label: 'Record label name', value: f.artist, note: 'Your artist name. Words like “none” or “independent” are refused.' },
        { label: 'Originally released', value: now, note: 'Today, because it hasn’t been out before.' }, { label: 'Sales start date', value: r.date }, { label: 'Explicit content', value: f.explicit }
      ]
    },
    {
      id: 'audio', title: 'Add Audio', text: 'The answers have to be exactly the same as in Album Details.', fields: [
        { label: 'File', value: sound }, ...optional('Title version', r.version), { label: 'Composer', value: f.composers }, ...optional('Lyricist', f.lyricists),
        { label: 'Contributor', value: f.producers || (f.usesAi ? f.artist : ''), note: f.producers || f.usesAi ? 'As producer.' : 'You can leave this out.' },
        code('ISRC', r.isrc), { label: 'Explicit content', value: f.explicit }, { label: 'Audio language', value: f.language }
      ]
    },
    { id: 'artwork', title: 'Add Artwork', fields: [{ label: 'File', value: cover }] },
    {
      id: 'stores', title: 'Manage Stores', fields: [], text: f.usesAi
        ? 'Choose “Select all stores”, then switch off the ones that don’t take AI music from RouteNote: Amazon, the Content Recognition options, and Melon, Genie, Bugs, Flo and Vibe. Leave the territories empty for the whole world.'
        : 'Choose “Select all stores”, and leave the territories empty for the whole world.'
    },
    { id: 'send', title: 'Choose “Distribute Free”', text: `Not the paid one next to it. You keep ${d.keeps} of what stores pay. Then tell Riff that you sent it.`, fields: [] }
  ]
}

/** The files in the kit: the song, the cover and the sheet. */
export function kitFiles(p: Project): [sound: string, cover: string, sheet: string] {
  const name = safeName(p.release.artist.trim() ? `${p.release.artist.trim()} - ${p.title.trim()}` : p.title)
  return [`${name}.${DISTRIBUTOR[p.release.distributor].audio.ext}`, `${name}.jpg`, 'Details.txt']
}

/** The same as the steps on screen, as a plain text file to keep next to the sound and the cover. */
export function kitSheet(p: Project, people: People, now: string): string {
  const d = DISTRIBUTOR[p.release.distributor]
  const { ai } = p.release
  const out = [`${p.title.trim()} by ${p.release.artist.trim()}`, `For ${d.name} ${d.plan}: ${d.login}`, `Written by Riff on ${now}. This file has legal names in it, so only share it with your distributor.`, '']
  kitSteps(p, people, now).forEach((s, i) => {
    out.push(`${i + 1}. ${s.title}`, ...(s.text ? [`   ${s.text}`] : []))
    for (const f of s.fields) out.push(`   ${f.label}: ${[f.value, f.note && `(${f.note})`].filter(Boolean).join(' ')}`)
    out.push('')
  })
  if (ai) {
    const links = toolLinks(ai.tools)
    out.push('If the form or the team asks about AI, answer truthfully', `   ${aiText(ai)}`, ...links.map((l) => `   ${l}`), '')
  }
  // Notepad on Windows shows everything on one line without these.
  return out.join('\r\n')
}
