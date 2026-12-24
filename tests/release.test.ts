import { describe, expect, it } from 'vitest'
import { emptyProject, newLane, normalizeProject, type Project } from '../src/shared/project'
import {
  LANGUAGES, NO_PEOPLE, addWorkingDays, aiText, dateAdvice, freshRelease, fridayFrom, isIsrc, isSpotifyArtist, isUpc, normalizePeople, normalizeRelease,
  rightsLine, storeTitle, today, type People, type ReleaseInfo
} from '../src/shared/release'
import { explicitWords, suggestExplicit } from '../src/shared/explicit'
import { audioFacts, isReady, readiness, titleProblem, type AudioFacts, type CoverFacts, type ReadyInput } from '../src/shared/readiness'

const NOW = '2026-12-24' // a Thursday
const info = (r: Partial<ReleaseInfo> = {}): ReleaseInfo => ({ ...normalizeRelease(null), ...r })

describe('release details', () => {
  it('survive a round trip through the song file, and junk does not', () => {
    const r = info({ artist: 'Ann Lee', guests: ['Bo'], genre: 'Pop', language: 'en', explicit: false, date: '2027-02-12', ai: { music: true, vocals: false, lyrics: false, tools: 'X' }, links: { spotify: 'https://open.spotify.com/track/1' } })
    expect(normalizeRelease(JSON.parse(JSON.stringify(r)))).toEqual(r)
    expect(normalizeProject({ ...emptyProject(), release: r }).release).toEqual(r)
    const junk = normalizeRelease({ artist: 4, genre: 'Nope', language: 'xx', explicit: 'yes', date: '2027-02-31', distributor: 'evil', links: { spotify: 'javascript:alert(1)' }, spotifyArtist: 'http://x.y', videos: [{ id: '../../etc' }, null], done: 'no' })
    expect(junk).toEqual(normalizeRelease(null))
  })

  it('never hold legal names', () => {
    const p = normalizeProject({ ...emptyProject(), release: { artist: 'A', owner: 'Real Name', writers: [{ name: 'Real Name' }], people: { owner: 'Real Name' } } })
    expect(JSON.stringify(p)).not.toContain('Real Name')
    expect(normalizePeople({ writers: [{ name: 'Ann Lee', words: true }, null, 3], producers: ['Bo', 1], owner: 5 })).toEqual({ writers: [{ name: 'Ann Lee', words: true, music: false }], producers: ['Bo'], owner: '' })
  })

  it('start over for a copy of the song', () => {
    const r = freshRelease(info({ artist: 'A', isrc: 'X', status: 'live', done: ['a'], videos: [{ id: 'abcdefgh', title: '', at: 1 }] }))
    expect(r).toMatchObject({ artist: 'A', isrc: '', status: 'draft', done: [], videos: [] })
  })

  it('put a guest in the title for RouteNote and leave them out for SoundOn', () => {
    const r = info({ guests: ['Bo', ' ', 'Cy'] })
    expect(storeTitle(' Tape ', r, 'routenote')).toBe('Tape (feat. Bo & Cy)')
    expect(storeTitle(' Tape ', r, 'soundon')).toBe('Tape')
  })

  it('write the copyright lines and the AI answer', () => {
    expect(rightsLine(info(), { ...NO_PEOPLE, owner: ' Ann Lee ' }, NOW)).toBe('2026 Ann Lee')
    expect(rightsLine(info({ year: 2025 }), NO_PEOPLE, NOW)).toBe('')
    expect(aiText({ music: true, vocals: false, lyrics: false, tools: 'ACE-Step' })).toBe('The music was made with AI tools. The vocals are sung by a real person. The lyrics were written by a person. Tools used: ACE-Step.')
    expect(aiText({ music: false, vocals: false, lyrics: false, tools: 'left over' })).not.toContain('left over')
  })

  it('know codes, links and languages', () => {
    expect([isIsrc('US-S1Z-99-00001'), isIsrc('USS1Z99'), isUpc('0 12345 67890 5'), isUpc('123')]).toEqual([true, false, true, false])
    expect([isSpotifyArtist('https://open.spotify.com/artist/0OdUWJ0sBjDrqHygGUXeCF?si=1'), isSpotifyArtist('https://open.spotify.com/track/0OdUWJ0sBjDrqHygGUXeCF')]).toEqual([true, false])
    expect(new Set(LANGUAGES.map(([c]) => c)).size).toBe(LANGUAGES.length)
  })
})

describe('dates', () => {
  it('count working days and find Fridays', () => {
    expect(addWorkingDays(NOW, 1)).toBe('2026-12-25')
    expect(addWorkingDays(NOW, 2)).toBe('2026-12-28')
    expect(fridayFrom(NOW)).toBe('2026-12-25')
    expect(fridayFrom('2026-12-25')).toBe('2026-12-25')
    expect(today(new Date(2026, 0, 3, 23, 59))).toBe('2026-01-03')
  })

  it('leave room for the distributor and for a pitch', () => {
    const a = dateAdvice('', NOW, 'routenote')
    // 16 working days end on 15 January; two more weeks to reach stores.
    expect(a).toEqual({ inStores: '2027-01-29', suggested: '2027-02-05', verdict: 'none' })
    expect(dateAdvice('2026-12-01', NOW, 'routenote').verdict).toBe('past')
    expect(dateAdvice('2027-01-15', NOW, 'routenote').verdict).toBe('soon')
    expect(dateAdvice('2027-02-01', NOW, 'routenote').verdict).toBe('tight')
    expect(dateAdvice(a.suggested, NOW, 'routenote').verdict).toBe('good')
    expect(dateAdvice('', NOW, 'soundon').inStores < a.inStores).toBe(true)
  })
})

describe('explicit words', () => {
  it('finds swearing, points at themes and leaves innocent words alone', () => {
    expect(suggestExplicit('[Verse]\nwhat the fuck\nI care')).toBe('yes')
    expect(suggestExplicit('you had me overdosing on love')).toBe('maybe')
    expect(suggestExplicit('Classic glass, a cockpit, Scunthorpe, passing the assembly\nshiitake and Dickens')).toBe('no')
    expect(suggestExplicit(' \n ')).toBeNull()
    expect(explicitWords('[Shit]\nkill the lights\nshit happens')[0]).toMatchObject({ word: 'shit', kind: 'swearing', line: 'shit happens' })
  })
})

describe('titles', () => {
  it('that stores send back are caught before they do', () => {
    const of = (t: string) => titleProblem(t, 'Ann Lee', 'routenote')?.state ?? null
    expect(['', 'Untitled', 'Tape (feat. Bo)', 'Tape prod. by Bo', 'Drake type beat', 'Tape (Explicit)', 'Tape www.ann.com', 'Tape 🎵', 'Track 1', 'Ann Lee - Tape'].map(of)).toEqual(Array(10).fill('fix'))
    expect(['LATE NIGHT', 'late night', 'Tape (Bo Remix)'].map(of)).toEqual(['think', 'think', 'think'])
    expect(['Late Night Tape', 'Défaire', '夜のテープ', "Don't (Leave) Me!", 'Soft', 'Clean'].map(of)).toEqual(Array(6).fill(null))
    const long = 'one Two three four five six seven eight nine ten eleven twelve thirteen'
    expect(titleProblem(long, '', 'routenote')?.state).toBe('fix')
    expect(titleProblem(long, '', 'soundon')).toBeNull()
  })
})

const goodAudio: AudioFacts = { seconds: 185, loudness: { integrated: -14, shortTermMax: -11, range: 6, truePeak: -1.1 }, silentStart: 0.1, silentEnd: 2, clipped: 0 }
const goodCover: CoverFacts = { width: 3000, height: 3000, bytes: 4e6, type: 'image/jpeg', title: 'Late Night', artist: 'Ann Lee' }
const goodPeople: People = { writers: [{ name: 'Ann Lee', words: true, music: true }], producers: [], owner: 'Ann Lee' }

function song(r: Partial<ReleaseInfo> = {}): Project {
  const lane = newLane('Lead', 'vocal')
  const tune = {} as Project['lanes'][0]['takes'][0]['tune']
  return {
    ...emptyProject(), title: 'Late Night',
    lanes: [{ ...lane, takes: [{ id: 't1', name: 'Take 1', kind: 'recorded', start: 0, duration: 9, tune }], clips: [{ take: 't1', start: 0, offset: 0, length: 9 }] }] as Project['lanes'],
    release: info({ artist: 'Ann Lee', genre: 'Pop', language: 'en', explicit: false, date: '2027-02-12', ai: { music: true, vocals: false, lyrics: false, tools: '' }, ...r })
  }
}
const input = (over: Partial<ReadyInput> = {}): ReadyInput => ({
  project: song(), people: goodPeople, audio: goodAudio, cover: goodCover, ai: { music: true, vocals: false, lyrics: 'unknown', tools: [], text: '' }, missing: new Set(), now: NOW, ...over
})
const state = (i: ReadyInput, id: string) => readiness(i).find((x) => x.id === id)?.state

describe('readiness', () => {
  it('has nothing to say about a song that is ready', () => {
    const items = readiness(input())
    expect(items.filter((i) => i.state !== 'ok')).toEqual([])
    expect(isReady(items)).toBe(true)
    expect(isReady(readiness(input({ audio: null })))).toBe(false)
  })

  it('knows each distributor’s limits', () => {
    const soundon = { project: song({ distributor: 'soundon' }) }
    const short = { audio: { ...goodAudio, seconds: 45 } }
    expect([state(input(short), 'length'), state(input({ ...soundon, ...short }), 'length')]).toEqual(['think', 'fix'])
    expect(state(input({ audio: { ...goodAudio, seconds: 29 } }), 'length')).toBe('fix')
    const quiet = { audio: { ...goodAudio, silentEnd: 6 } }
    expect([state(input(quiet), 'silence'), state(input({ ...soundon, ...quiet }), 'silence')]).toEqual(['think', 'fix'])
    const heavy = { cover: { ...goodCover, bytes: 12e6 } }
    expect([state(input(heavy), 'cover'), state(input({ ...soundon, ...heavy }), 'cover')]).toEqual(['ok', 'fix'])
  })

  it('listens to the master', () => {
    const at = (integrated: number, truePeak: number, clipped = 0) => {
      const i = input({ audio: { ...goodAudio, clipped, loudness: { ...goodAudio.loudness, integrated, truePeak } } })
      return [state(i, 'loudness'), state(i, 'peaks')]
    }
    expect(at(-14, -1)).toEqual(['ok', 'ok'])
    expect(at(-9, -1)).toEqual(['think', 'ok'])
    expect(at(-9, -2)).toEqual(['ok', 'ok'])
    expect(at(-20, -6)).toEqual(['think', 'ok'])
    expect(at(-14, 0.4)).toEqual(['ok', 'fix'])
    expect(at(-14, -0.01, 3)).toEqual(['ok', 'fix'])
    expect(at(-Infinity, -Infinity)[0]).toBe('fix')
  })

  it('notices what is missing, muted or out of date', () => {
    expect(state(input({ missing: new Set(['t1']) }), 'vocals')).toBe('fix')
    const muted = song()
    muted.lanes[0].muted = true
    expect(state(input({ project: muted }), 'vocals')).toBe('fix')
    expect(state(input({ project: { ...song(), lanes: [] } }), 'vocals')).toBe('fix')
    expect(state(input({ project: { ...song({ instrumental: true }), lanes: [] } }), 'vocals')).toBe('ok')
    // Singing recorded elsewhere and imported is not a mistake, but AI backing alone still leaves nobody singing.
    const brought = (source?: object) => ({ ...song(), lanes: song().lanes.map((l) => ({ ...l, kind: 'music' as const, takes: l.takes.map((t) => ({ ...t, kind: 'imported' as const, ...source })) })) })
    expect(state(input({ project: brought() }), 'vocals')).toBe('think')
    expect(state(input({ project: brought({ source: { engine: 'ACE-Step 1.5', prompt: '' } }) }), 'vocals')).toBe('fix')
    expect(state(input({ people: NO_PEOPLE }), 'details')).toBe('fix')
    expect(state(input({ people: { ...goodPeople, writers: [{ name: 'Annie', words: true, music: true }] } }), 'details')).toBe('think')
    expect(state(input({ cover: null }), 'cover')).toBe('fix')
    expect(state(input({ cover: { ...goodCover, title: 'Old name' } }), 'cover')).toBe('fix')
    expect(state(input({ project: song({ ai: null }) }), 'ai')).toBe('fix')
    expect(state(input({ project: song({ ai: { music: false, vocals: false, lyrics: false, tools: '' } }) }), 'ai')).toBe('think')
    expect(state(input({ project: { ...song(), lyrics: 'oh shit' } }), 'explicit')).toBe('think')
  })
})

describe('measuring a master', () => {
  it('finds silence at both ends and flat tops', () => {
    const sr = 1000
    const x = new Float32Array(sr * 10)
    for (let i = sr * 2; i < sr * 7; i++) x[i] = 0.5 * Math.sin(i)
    x.fill(1, 4000, 4005)
    const f = audioFacts([x, new Float32Array(sr * 10)], sr, goodAudio.loudness)
    expect(f.seconds).toBe(10)
    expect(f.silentStart).toBeCloseTo(2, 1)
    expect(f.silentEnd).toBeCloseTo(3, 1)
    expect(f.clipped).toBe(1)
    expect(audioFacts([new Float32Array(sr)], sr, goodAudio.loudness)).toMatchObject({ silentStart: 1, silentEnd: 1, clipped: 0 })
  })
})
