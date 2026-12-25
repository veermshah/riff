import { beforeEach, describe, expect, it, vi } from 'vitest'

// The app's account code as it runs in a browser: several tabs with one database,
// one cookie and one localStorage, and several people using them.
vi.mock('../src/renderer/src/lib/db', () => import('./helpers/memoryDb'))
const { dbs } = await import('./helpers/memoryDb')

const PEOPLE = { anna: { id: 'anna', email: 'anna@example.com' }, ben: { id: 'ben', email: 'ben@example.com' } }
type Name = keyof typeof PEOPLE
interface Row { id: string; revision: number; deleted_at: string | null; data: Record<string, unknown> | null; device: string; updated_at: string }

/** The account's server, and the browser that talks to it. */
function world() {
  const rows: Record<Name, Record<string, Map<string, Row>>> = { anna: { songs: new Map(), notes: new Map() }, ben: { songs: new Map(), notes: new Map() } }
  const w = {
    /** Who the browser's cookie belongs to. */
    cookie: null as Name | null,
    /** Seconds a pass lasts. Under a minute is renewed for every request. */
    pass: 900,
    /** Whether tabs hear about each other. */
    events: true,
    down: false,
    has: (who: Name, table = 'songs') => [...rows[who][table].values()].filter((r) => r.data).map((r) => r.id).sort()
  }
  const fetch = async (url: string, init: RequestInit) => {
    if (w.down) throw new TypeError('offline')
    const u = new URL(url)
    const last = u.pathname.split('/').pop()!
    const body = init.body ? JSON.parse(init.body as string) as Record<string, unknown> : {}
    const me = w.cookie && PEOPLE[w.cookie]
    if (u.pathname.includes('/auth/')) {
      if (u.pathname.endsWith('/sign-in/email')) {
        const who = Object.values(PEOPLE).find((p) => p.email === body.email)!
        w.cookie = who.id as Name
        return Response.json({ user: who })
      }
      if (last === 'sign-out') { w.cookie = null; return Response.json({}) }
      if (last === 'get-session') return Response.json(me ? { user: me } : null)
      if (last === 'token') return me ? Response.json({ token: `h.${btoa(JSON.stringify({ iat: 0, exp: w.pass, sub: me.id }))}.s` }) : Response.json({ code: 'UNAUTHORIZED' }, { status: 401 })
      return Response.json({ status: true })
    }
    const { sub } = JSON.parse(atob((init.headers as Record<string, string>).authorization.split('.')[1])) as { sub: Name }
    const table = rows[sub][last]
    const id = u.searchParams.get('id')?.slice(3)
    if (init.method === 'GET') return Response.json(id ? [table.get(id)].filter(Boolean) : [...table.values()])
    if (init.method === 'DELETE') { table.clear(); return new Response(null, { status: 204 }) }
    const now = table.get(id ?? (body.id as string))
    if (init.method === 'PATCH' && `eq.${now?.revision}` !== u.searchParams.get('revision')) return Response.json([])
    const row = { device: '', data: null, ...now, ...body, id: id ?? (body.id as string), revision: (now?.revision ?? 0) + 1, updated_at: '2026-12-24T10:00:00Z', deleted_at: body.data ? null : 'x' } as Row
    table.set(row.id, row)
    return Response.json([{ revision: row.revision }])
  }
  const saved = new Map<string, string>()
  const page = Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval, fetch })
  const write = (key: string, newValue: string | null) => {
    if (newValue === null) saved.delete(key)
    else saved.set(key, newValue)
    if (w.events) queueMicrotask(() => page.dispatchEvent(Object.assign(new Event('storage'), { key, newValue })))
  }
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => write(k, v), removeItem: (k: string) => write(k, null) })
  return { ...w, w, saved }
}

/** Open Riff in a new tab, or start it again. */
async function tab() {
  vi.resetModules()
  const [account, library, notebook, { normalizeProject }, { newNote }] = await Promise.all([
    import('../src/renderer/src/lib/account'), import('../src/renderer/src/lib/library'), import('../src/renderer/src/lib/notebook'), import('@shared/project'), import('@shared/notes')
  ])
  account.startAccount()
  return {
    ...account,
    in: (who: Name) => account.signIn(PEOPLE[who].email, 'password-1').then(() => account.syncNow()),
    write: (id: string) => library.saveSong({ project: normalizeProject({ id, title: id, sections: [{ id: 'a', name: 'Verse', bars: 4 }] }), turns: [], updatedAt: 1 }),
    note: (text: string) => notebook.saveNote(newNote(text)),
    songs: async () => (await library.listSongs()).map((r) => r.project.id).sort()
  }
}
const who = (t: Awaited<ReturnType<typeof tab>>) => t.accountState().user?.id ?? null
const soon = (ms = 20) => new Promise((r) => setTimeout(r, ms))

beforeEach(() => dbs.clear())

describe('two tabs', () => {
  it('follows when somebody else signs in in the other tab, and signs nobody out', async () => {
    const { w } = world()
    w.pass = 30
    const one = await tab()
    await one.in('anna')
    await one.write('annas')
    await one.syncNow()
    const two = await tab()
    // The first tab hasn't heard yet when it next syncs.
    w.events = false
    await two.in('ben')
    await one.syncNow(true)
    await one.syncNow()
    expect([who(one), who(two), w.cookie]).toEqual(['ben', 'ben', 'ben'])
    expect(one.accountState().ended).toBeNull()
    expect([w.has('anna'), w.has('ben')]).toEqual([['annas'], []])
  })

  it('throws away a pass that was for the person before', async () => {
    const { w } = world()
    const one = await tab()
    await one.in('anna')
    const two = await tab()
    await two.in('ben')
    await soon()
    expect(who(one)).toBe('ben')
    await one.syncNow(true)
    expect([who(one), who(two), one.accountState().problem]).toEqual(['ben', 'ben', null])
    expect(w.cookie).toBe('ben')
  })

  it('opens as whoever is really signed in', async () => {
    const { w } = world()
    await (await tab()).in('anna')
    w.cookie = 'ben'
    const later = await tab()
    await soon()
    expect(who(later)).toBe('ben')
    expect(w.cookie).toBe('ben')
  })

  it('still ends in every tab when the session is over', async () => {
    const { w } = world()
    w.pass = 30
    const one = await tab()
    await one.in('anna')
    const two = await tab()
    await soon()
    w.cookie = null
    await one.syncNow(true)
    await soon()
    expect([who(one), who(two), one.accountState().ended]).toEqual([null, null, 'anna@example.com'])
  })
})

describe('several people on one computer', () => {
  it('gives everything made before anybody signed in to the first one who does', async () => {
    const { w } = world()
    const t = await tab()
    await t.write('early')
    await t.note('early note')
    await t.in('anna')
    expect([w.has('anna'), w.has('anna', 'notes').length]).toEqual([['early'], 1])
    expect(t.accountState().unsure).toEqual({ songs: 0, notes: 0 })
  })

  it('still knows whose those were when the first sync never got through', async () => {
    const { w } = world()
    const t = await tab()
    await t.write('early')
    w.pass = 0
    await t.signIn('anna@example.com', 'x')
    w.down = true
    await t.syncNow()
    w.down = false
    w.cookie = null
    const later = await tab()
    await later.in('ben')
    expect([w.has('anna'), w.has('ben')]).toEqual([[], []])
    expect(later.accountState().others).toEqual({ songs: 1, notes: 0 })
  })

  it("keeps what was written after a session ended by itself out of the next person's account", async () => {
    const { w } = world()
    w.pass = 30
    const t = await tab()
    await t.in('anna')
    w.cookie = null
    await t.syncNow(true)
    expect(t.accountState().ended).toBe('anna@example.com')
    // Riff was closed and opened in between, too.
    const later = await tab()
    await later.write('annas')
    await later.note('annas note')
    await soon()
    await later.in('ben')
    await later.syncNow(true)
    expect([w.has('ben'), w.has('ben', 'notes')]).toEqual([[], []])
    expect([later.accountState().others, later.accountState().unsure]).toEqual([{ songs: 1, notes: 1 }, { songs: 0, notes: 0 }])
    // They are waiting for Anna, who doesn't have to be asked.
    await later.signOut()
    await later.in('anna')
    expect([w.has('anna'), w.has('anna', 'notes').length]).toEqual([['annas'], 1])
  })

  it('keeps what was written offline for the one who wrote it', async () => {
    const { w } = world()
    w.pass = 30
    const t = await tab()
    await t.in('anna')
    w.down = true
    await t.write('annas')
    await t.syncNow()
    w.down = false
    w.cookie = 'ben'
    const later = await tab()
    await soon(50)
    await later.syncNow(true)
    expect(who(later)).toBe('ben')
    expect(w.has('ben')).toEqual([])
    expect(later.accountState().others.songs).toBe(1)
  })

  it('asks before taking what was made after signing out, and does as told', async () => {
    const { w } = world()
    const t = await tab()
    await t.in('anna')
    await t.write('annas')
    await t.signOut()
    await t.write('whose')
    await t.note('whose note')
    await soon()
    await t.in('ben')
    expect(t.accountState().unsure).toEqual({ songs: 1, notes: 1 })
    expect(t.accountState().others).toEqual({ songs: 1, notes: 0 })
    expect([w.has('ben'), w.has('ben', 'notes')]).toEqual([[], []])

    await t.addToAccount('unsure')
    expect([w.has('ben'), w.has('ben', 'notes').length]).toEqual([['whose'], 1])
    expect(t.accountState().unsure).toEqual({ songs: 0, notes: 0 })
    // What Anna's account holds is still hers alone.
    expect(w.has('anna')).toEqual(['annas'])
  })

  it('leaves them here for good when told so, unless they are added later', async () => {
    const { w } = world()
    const t = await tab()
    await t.in('anna')
    await t.signOut()
    await t.write('whose')
    await soon()
    await t.in('ben')
    await t.keepOut()
    await t.write('whose')
    await t.syncNow(true)
    expect([w.has('ben'), t.accountState().unsure.songs, t.accountState().others.songs]).toEqual([[], 0, 1])
    await t.addToAccount('others')
    expect(w.has('ben')).toEqual(['whose'])
  })

  it('asks again after an account was emptied and left', async () => {
    const { w } = world()
    const t = await tab()
    await t.in('anna')
    await t.write('annas')
    await t.syncNow()
    await t.deleteAccount('password-1')
    expect([w.has('anna'), await t.songs()]).toEqual([[], ['annas']])
    await t.in('ben')
    expect([w.has('ben'), t.accountState().unsure.songs]).toEqual([[], 1])
  })

  it("forgets nothing that was deleted from another account while it wasn't in use", async () => {
    const { w } = world()
    const t = await tab()
    await t.in('anna')
    await t.write('annas')
    await t.syncNow()
    await t.signOut()
    await (await import('../src/renderer/src/lib/library')).deleteSong('annas')
    await t.in('ben')
    expect(w.has('anna')).toEqual(['annas'])
    await t.signOut()
    await t.in('anna')
    expect([w.has('anna'), await t.songs()]).toEqual([[], []])
  })
})
