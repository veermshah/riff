import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../src/renderer/src/lib/db'

// The app's own storage and syncing, with the browser's database swapped for one in memory.
const dbs = vi.hoisted(() => new Map<string, Map<string, unknown>>())
vi.mock('../src/renderer/src/lib/db', () => ({
  store: <T>(db: { name: string }, name: string): Store<T> => {
    const all = () => {
      const key = `${db.name}/${name}`
      if (!dbs.has(key)) dbs.set(key, new Map())
      return dbs.get(key) as Map<string, T>
    }
    const copy = <V>(v: V): V => structuredClone(v)
    return {
      get: async (k) => copy(all().get(k) ?? null),
      put: async (k, v) => { all().set(k, copy(v)); return true },
      delete: async (k) => { all().delete(k); return true },
      keys: async () => [...all().keys()],
      all: async () => copy([...all().values()]),
      tryAll: async () => copy([...all().values()]),
      change: async (k, to) => {
        const next = to(copy(all().get(k) ?? null))
        if (next === null) all().delete(k)
        else if (next !== undefined) all().set(k, copy(next))
        return true
      }
    }
  }
}))

const { accountClient, remoteOf } = await import('@shared/account')
const { syncCollection } = await import('@shared/sync')
const { newLane, normalizeProject } = await import('@shared/project')
const { newNote } = await import('@shared/notes')
const { DEFAULT_TUNE } = await import('@shared/song')
const audio = await import('../src/renderer/src/lib/audioStore')
const { bringBack, letGo, notes, songs } = await import('../src/renderer/src/lib/collections')
const library = await import('../src/renderer/src/lib/library')
const notebook = await import('../src/renderer/src/lib/notebook')
const release = await import('../src/renderer/src/lib/releaseStore')
const { homeOf, listKept } = await import('../src/renderer/src/lib/syncStore')

const ME = 'u1'
interface Stored { id: string; revision: number; deleted_at: string | null; updated_at: string; device: string; title: string; data: Record<string, unknown> | null }

/** The database behind the account, and everything that was ever sent to it. */
function server() {
  const tables: Record<string, Map<string, Stored>> = { songs: new Map(), notes: new Map() }
  const sent: string[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push(`${url} ${init.body ?? ''}`)
    const u = new URL(url)
    if (u.pathname.endsWith('/token')) return Response.json({ token: `h.${btoa(JSON.stringify({ iat: 0, exp: 900, sub: ME }))}.s` })
    const table = tables[u.pathname.split('/').pop()!]
    const id = u.searchParams.get('id')?.slice(3)
    const body = init.body ? JSON.parse(init.body as string) as Partial<Stored> : null
    if (init.method === 'GET') return Response.json(id ? [table.get(id)].filter(Boolean) : [...table.values()])
    const now = table.get(id ?? body!.id!)
    if (init.method === 'POST' && now) return Response.json({ code: '23505' }, { status: 409 })
    if (init.method === 'PATCH' && `eq.${now?.revision}` !== u.searchParams.get('revision')) return Response.json([])
    const row = { id: '', title: '', device: '', data: null, ...now, ...body, revision: (now?.revision ?? 0) + 1, updated_at: '2026-12-24T10:00:00Z', deleted_at: body!.data ? null : '2026-12-24T10:00:00Z' }
    table.set(row.id, row)
    return Response.json([{ revision: row.revision }])
  }) as unknown as typeof globalThis.fetch
  const remote = remoteOf(accountClient({ config: { authUrl: 'https://auth.test/auth', dataUrl: 'https://data.test/rest', origin: 'https://riff.test' }, fetch }), ME)
  const sync = async () => {
    const report = await syncCollection(songs(ME), remote, { all: true })
    return syncCollection(notes(ME), remote, { all: true }, report)
  }
  /** What another computer did. */
  const elsewhere = (table: string, id: string, data: Record<string, unknown> | null) => {
    const now = tables[table].get(id)
    tables[table].set(id, { title: '', updated_at: '2026-12-24T11:00:00Z', ...now, id, revision: (now?.revision ?? 0) + 1, device: 'Studio PC', data, deleted_at: data ? null : 'x' })
  }
  return { tables, sent, sync, elsewhere }
}

const TAKE = 'v0000000a-take'
const sound = { sampleRate: 44100, channels: [new Float32Array([0.123456, 0.654321])] }
const song = (id = 's1') => normalizeProject({
  id, title: 'Late Night Tape', sections: [{ id: 'a', name: 'Verse', bars: 4 }], lyrics: 'streetlights hum', release: { artist: 'The Artist' },
  lanes: [{ ...newLane('Lead vocal', 'vocal'), takes: [{ id: TAKE, name: 'Take 1', kind: 'recorded', start: 0, duration: 2, tune: DEFAULT_TUNE }] }]
})
const save = (project = song(), turns = [{ role: 'user' as const, text: 'SECRET-CHAT make it sadder' }]) => library.saveSong({ project, turns, updatedAt: 1 })
const names = { writers: [{ name: 'SECRET-WRITER', words: true, music: false }], producers: ['SECRET-PRODUCER'], owner: 'SECRET-OWNER' }

beforeEach(() => dbs.clear())

describe('what leaves this computer', () => {
  it('is the song and the note, and none of what the app promises to keep here', async () => {
    const s = server()
    await save()
    await audio.putAudio(TAKE, 'raw', sound)
    await audio.putExtra(TAKE, 'score', 'SECRET-SCORE')
    await release.savePeople('s1', names)
    await release.covers.put('s1', { file: new Blob(['SECRET-COVER']), photo: null, design: 'SECRET-DESIGN', title: 'SECRET-PRINTED', artist: '' })
    const memo = newNote('hummed on the bus', 'voice', { memo: { duration: 3 } })
    await notebook.putMemo(memo.id, sound)
    await notebook.saveNote(memo)
    vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'riff.computer' ? 'MacBook' : 'SECRET-SETTING'), setItem() {}, removeItem() {} })
    await s.sync()
    vi.unstubAllGlobals()

    const [row] = s.tables.songs.values()
    expect(Object.keys(row.data!).sort()).toEqual(['device', 'project', 'takes', 'v'])
    expect(row.data!.takes).toEqual({ [TAKE]: 'MacBook' })
    expect((row.data!.project as { lyrics: string }).lyrics).toBe('streetlights hum')
    const [note] = s.tables.notes.values()
    expect(Object.keys(note.data!).sort()).toEqual(['device', 'memo', 'note', 'v'])
    expect(note.data!.memo).toBe('MacBook')

    const everything = s.sent.join('\n')
    expect(everything).toContain('The Artist')
    expect(everything).not.toMatch(/SECRET/)
    expect(everything).not.toMatch(/0\.1234|0\.6543|pcm|sampleRate/)
  })

  it('holds nothing private even when a song carries a stray field', async () => {
    const s = server()
    await save({ ...song(), people: names, apiKey: 'SECRET-KEY', release: { ...song().release, people: names, legalName: 'SECRET-NAME' } } as never)
    await s.sync()
    expect(s.sent.join('\n')).not.toMatch(/SECRET/)
  })
})

describe('what another computer deletes', () => {
  const start = async (withAudio: boolean) => {
    const s = server()
    await save()
    if (withAudio) await audio.putAudio(TAKE, 'raw', sound)
    await s.sync()
    return s
  }
  const recorded = async () => (await audio.getAudio(TAKE, 'raw')) !== null

  it('is set aside when its recordings are only here, and survives tidying up', async () => {
    const s = await start(true)
    await library.saveSong({ project: song('other'), turns: [], updatedAt: 1 })
    await library.saveSong({ project: { ...song('other'), lanes: [] }, turns: [], updatedAt: 2 })
    s.elsewhere('songs', 's1', null)
    await s.sync()
    expect(await library.loadSong('s1')).toBeNull()
    await library.openLibrary()
    await new Promise((r) => setTimeout(r, 20))
    expect(await recorded()).toBe(true)

    const [kept] = (await listKept())!
    expect(kept).toMatchObject({ title: 'Late Night Tape', deleted: true })
    expect(await bringBack(kept)).toBe(true)
    expect(await listKept()).toEqual([])
    expect((await library.listSongs()).map((r) => r.project.lanes[0]?.takes[0]?.id)).toContain(TAKE)
  })

  it('is set aside when a take is dropped from a song that stays', async () => {
    const s = await start(true)
    s.elsewhere('songs', 's1', { v: 1, project: { ...song(), lanes: [] }, takes: {} })
    await s.sync()
    expect((await library.loadSong('s1'))!.project.lanes).toEqual([])
    expect((await listKept())![0]).toMatchObject({ by: 'Studio PC', deleted: false })
    // Letting go is what finally clears the recording.
    await letGo((await listKept())![0])
    await library.openLibrary()
    await new Promise((r) => setTimeout(r, 20))
    expect(await recorded()).toBe(false)
  })

  it('takes legal names and a cover along when it is brought back', async () => {
    const s = await start(false)
    await release.savePeople('s1', names)
    s.elsewhere('songs', 's1', null)
    await s.sync()
    await bringBack((await listKept())![0])
    const [back] = await library.listSongs()
    expect((await release.loadPeople(back.project.id)).owner).toBe('SECRET-OWNER')
  })

  it('just goes when nothing of it exists only here', async () => {
    const s = await start(false)
    s.elsewhere('songs', 's1', null)
    await s.sync()
    expect([await library.listSongs(), await listKept()]).toEqual([[], []])
  })

  it('keeps a voice memo that was recorded here', async () => {
    const s = server()
    const memo = newNote('hummed', 'voice', { memo: { duration: 3 } })
    await notebook.putMemo(memo.id, sound)
    await notebook.saveNote(memo)
    await s.sync()
    s.elsewhere('notes', memo.id, null)
    await s.sync()
    expect(await notebook.listNotes()).toEqual([])
    await bringBack((await listKept())![0])
    expect((await notebook.listNotes())[0].id).toBe(memo.id)
    expect(await notebook.getMemo(memo.id)).not.toBeNull()
    await s.sync()
    expect(s.tables.notes.get(memo.id)!.deleted_at).toBeNull()
  })
})

describe('deleting here', () => {
  it('reaches the account for songs and for notes', async () => {
    const s = server()
    await save()
    const n = newNote('a line')
    await notebook.saveNote(n)
    await s.sync()
    await library.deleteSong('s1')
    await notebook.deleteNotes([n.id])
    await s.sync()
    expect([...s.tables.songs.values(), ...s.tables.notes.values()].map((r) => r.data)).toEqual([null, null])
  })
})

describe('a row that holds no song or note', () => {
  it('leaves what is here alone and says so', async () => {
    const s = server()
    await save()
    const n = newNote('a line')
    await notebook.saveNote(n)
    await s.sync()
    const bad: (Record<string, unknown>)[] = [{ v: 1 }, { v: 1, project: null }, { v: 1, project: {} }, { v: 1, project: { sections: 'x' } }, { v: 1, project: { sections: [] } }, { v: 1, project: 'text' }]
    for (const data of bad) {
      s.elsewhere('songs', 's1', data)
      s.elsewhere('notes', n.id, { v: 1, note: { id: n.id } })
      const report = await s.sync()
      expect(report.problems.map((p) => [p.table, p.kind]), JSON.stringify(data)).toEqual([['songs', 'newer'], ['notes', 'newer']])
      expect((await library.loadSong('s1'))!.project.title).toBe('Late Night Tape')
      expect((await notebook.listNotes())[0].text).toBe('a line')
    }
    // Nor is it overwritten by what changes here.
    await library.saveSong({ project: { ...song(), title: 'Changed here' }, turns: [], updatedAt: 3 })
    await s.sync()
    expect(s.tables.songs.get('s1')!.data).toEqual(bad.at(-1))
  })
})

describe('a song from another computer', () => {
  it('knows who has the recordings, and one from a newer Riff is left alone', async () => {
    const s = server()
    s.elsewhere('songs', 's9', { v: 1, project: song('s9'), takes: { [TAKE]: 'Studio PC' } })
    s.elsewhere('songs', 's10', { v: 2, project: { anything: true } })
    const report = await s.sync()
    expect(await homeOf(TAKE)).toBe('Studio PC')
    expect(report.problems).toEqual([{ table: 'songs', id: 's10', kind: 'newer' }])
    expect((await library.listSongs()).map((r) => r.project.id)).toEqual(['s9'])
    // Passing it on, this computer doesn't claim recordings it hasn't got.
    await library.saveSong({ project: { ...song('s9'), title: 'Renamed' }, turns: [], updatedAt: 3 })
    await s.sync()
    expect(s.tables.songs.get('s9')!.data!.takes).toEqual({ [TAKE]: 'Studio PC' })
    expect(s.tables.songs.get('s10')!.revision).toBe(1)
  })
})
