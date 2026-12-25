import { describe, expect, it } from 'vitest'
import { copyTitle, decide, emptyReport, fingerprint, syncCollection, SyncError, tidy, type Collection, type Mark, type Remote, type Row } from '@shared/sync'

// A small deterministic random source, so a failing run can be repeated from its seed.
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** An item is a list of marks people made: every edit adds one of its own. */
interface Doc { id: string; edits: string[] }

/** Stands in for the database: conditional writes, one at a time, with its own revisions. */
class Account {
  rows = new Map<string, Row>()
  write(id: string, base: number | null, data: Record<string, unknown> | null, device: string): number | null {
    const now = this.rows.get(id)
    if ((now?.revision ?? null) !== base) return null
    const revision = (now?.revision ?? 0) + 1
    // Through JSON and with its keys turned round, as jsonb would.
    const stored = data && (Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(data)) as object).reverse()) as Record<string, unknown>)
    this.rows.set(id, { id, revision, deleted: !data, data: stored, device, updatedAt: 0 })
    return revision
  }
}

class Computer {
  docs = new Map<string, Doc>()
  marks = new Map<string, Mark>()
  gone = new Set<string>()
  busy = new Set<string>()
  touched = new Set<string>()
  online = true
  /** Called wherever time passes, so people and other computers can get in between. */
  meanwhile: () => Promise<void> = async () => {}
  constructor(readonly name: string, readonly account: Account, readonly rnd: () => number, readonly newId: () => string) {}

  edit(id: string, mark: string) {
    this.docs.set(id, { id, edits: [...(this.docs.get(id)?.edits ?? []), mark] })
    this.touched.add(id)
  }
  delete(id: string) {
    this.gone.add(id)
    this.docs.delete(id)
  }

  /** `lossy` is the chance that a request, or only its answer, gets lost. */
  remote(lossy: number): Remote {
    const trip = async <R>(act: () => R): Promise<R> => {
      await this.meanwhile()
      if (!this.online || this.rnd() < lossy) throw new SyncError('offline')
      const r = act()
      await this.meanwhile()
      if (this.rnd() < lossy) throw new SyncError('offline')
      return r
    }
    return {
      heads: () => trip(() => [...this.account.rows.values()].map(({ id, revision, deleted }) => ({ id, revision, deleted }))),
      read: (_t, id) => trip(() => this.account.rows.get(id) ?? null),
      write: (_t, id, base, item) => trip(() => this.account.write(id, base, item?.data ?? null, this.name))
    }
  }

  collection(): Collection<Doc> {
    const pause = async <R>(r: R) => { await this.meanwhile(); return r }
    return {
      table: 'songs',
      ids: () => pause([...this.docs.keys()]),
      get: (id) => pause(this.docs.get(id) ?? null),
      pack: (d) => ({ title: d.id, data: { v: 1, edits: d.edits } }),
      content: (d) => d.edits,
      unpack: (row) => ({ id: row.id, edits: row.data!.edits as string[] }),
      replace: async (id, same, next) => {
        await this.meanwhile()
        if (this.busy.has(id)) return 'busy'
        if (!same(this.docs.get(id) ?? null)) return 'changed'
        if (next) this.docs.set(id, next)
        else this.docs.delete(id)
        return pause('done')
      },
      fork: async (id, same) => {
        await this.meanwhile()
        if (this.busy.has(id)) return { outcome: 'busy' }
        const d = this.docs.get(id) ?? null
        if (!same(d)) return { outcome: 'changed' }
        const copy = this.newId()
        this.docs.set(copy, { id: copy, edits: d!.edits })
        this.touched.add(copy)
        return pause({ outcome: 'done' as const, title: `${id} copy` })
      },
      marks: {
        get: async (id) => this.marks.get(id) ?? null,
        set: async (id, m) => { await this.meanwhile(); if (m) this.marks.set(id, m); else this.marks.delete(id) },
        ids: async () => [...this.marks.keys()]
      },
      gone: { ids: async () => [...this.gone], has: async (id) => this.gone.has(id), forget: async (id) => { this.gone.delete(id) } },
      foreign: async () => new Set()
    }
  }

  async sync(all: boolean, lossy = 0) {
    const touched = [...this.touched]
    this.touched.clear()
    try {
      const report = await syncCollection(this.collection(), this.remote(lossy), all ? { all: true } : { touched })
      report.waiting.forEach((id) => this.touched.add(id))
      return report
    } catch (err) {
      if (!(err instanceof SyncError)) throw err
      touched.forEach((id) => this.touched.add(id))
      return emptyReport()
    }
  }
}

function setUp(seed = 1, names = ['MacBook', 'Studio PC']) {
  const rnd = random(seed)
  const account = new Account()
  let n = 0
  const newId = () => `d${++n}`
  return { rnd, account, newId, computers: names.map((name) => new Computer(name, account, rnd, newId)) }
}

const all = (c: Computer) => [...c.docs.values()].map((d) => `${d.id}:${d.edits.join('')}`).sort()

describe('two computers', () => {
  it('carries new, changed and deleted items across', async () => {
    const { computers: [a, b] } = setUp()
    a.edit('x', '1')
    a.edit('y', '1')
    await a.sync(true)
    await b.sync(true)
    expect(all(b)).toEqual(['x:1', 'y:1'])
    b.edit('x', '2')
    b.delete('y')
    await b.sync(false)
    await a.sync(false)
    expect(all(a)).toEqual(['x:12'])
    expect(b.gone.size).toBe(0)
  })

  it('keeps both versions when both changed one', async () => {
    const { computers: [a, b] } = setUp()
    a.edit('x', '1')
    await a.sync(true)
    await b.sync(true)
    a.edit('x', 'A')
    b.edit('x', 'B')
    await a.sync(false)
    const report = await b.sync(false)
    expect(report.copies).toEqual([{ title: 'x copy', from: 'MacBook' }])
    expect(b.docs.get('x')!.edits).toEqual(['1', 'A'])
    await b.sync(false)
    await a.sync(false)
    expect(all(a)).toEqual(all(b))
    expect(all(a).map((d) => d.split(':')[1]).sort()).toEqual(['1A', '1B'])
  })

  it('makes no copy when both made the same change', async () => {
    const { computers: [a, b] } = setUp()
    a.edit('x', '1')
    b.edit('x', '1')
    await a.sync(true)
    expect((await b.sync(true)).copies).toEqual([])
    expect(all(b)).toEqual(['x:1'])
  })

  it('lets a change beat a deletion, whichever comes first', async () => {
    for (const deleterFirst of [true, false]) {
      const { computers: [a, b] } = setUp()
      a.edit('x', '1')
      await a.sync(true)
      await b.sync(true)
      a.delete('x')
      b.edit('x', '2')
      for (const c of deleterFirst ? [a, b, a] : [b, a, b]) await c.sync(false)
      expect([all(a), all(b)]).toEqual([['x:12'], ['x:12']])
    }
  })

  it('fetches again what is missing here but was never deleted here', async () => {
    const { account, computers: [a] } = setUp()
    a.edit('x', '1')
    await a.sync(true)
    a.docs.clear()
    await a.sync(true)
    expect(all(a)).toEqual(['x:1'])
    // The same with nothing remembered at all, as after clearing a browser.
    a.docs.clear()
    a.marks.clear()
    await a.sync(true)
    expect(all(a)).toEqual(['x:1'])
    expect(account.rows.get('x')!.revision).toBe(1)
  })

  it('knows its own version again when only the answer got lost', async () => {
    const { account, computers: [a] } = setUp()
    a.edit('x', '1')
    await a.sync(true)
    a.edit('x', '2')
    const deaf = a.remote(0)
    const write = deaf.write
    deaf.write = async (...args) => { await write(...args); throw new SyncError('offline') }
    await expect(syncCollection(a.collection(), deaf, { all: true })).rejects.toThrow()
    a.edit('x', '3')
    const report = await a.sync(true)
    expect(report.copies).toEqual([])
    expect(all(a)).toEqual(['x:123'])
    expect(account.rows.get('x')!.data!.edits).toEqual(['1', '2', '3'])
  })

  it('leaves an item in use alone and comes back to it', async () => {
    const { computers: [a, b] } = setUp()
    a.edit('x', '1')
    await a.sync(true)
    await b.sync(true)
    a.edit('x', '2')
    await a.sync(false)
    b.busy.add('x')
    expect((await b.sync(false)).waiting).toEqual(['x'])
    expect(all(b)).toEqual(['x:1'])
    b.busy.clear()
    await b.sync(false)
    expect(all(b)).toEqual(['x:12'])
  })

  it('goes on with the rest when one item is refused', async () => {
    const { computers: [a, b] } = setUp()
    for (const id of ['x', 'y', 'z']) a.edit(id, '1')
    const picky = a.remote(0)
    const write = picky.write
    picky.write = async (t, id, ...rest) => { if (id === 'y') throw new SyncError('too-big'); return write(t, id, ...rest) }
    const report = await syncCollection(a.collection(), picky, { all: true })
    expect(report.problems).toEqual([{ table: 'songs', id: 'y', kind: 'too-big' }])
    await b.sync(true)
    expect(all(b)).toEqual(['x:1', 'z:1'])
  })

  it("leaves another account's items out of this one", async () => {
    const { account, computers: [a] } = setUp()
    a.edit('x', '1')
    a.edit('y', '1')
    const report = await syncCollection({ ...a.collection(), foreign: async () => new Set(['x']) }, a.remote(0), { all: true })
    expect([...account.rows.keys()]).toEqual(['y'])
    expect(report.problems).toEqual([])
    // Unless the account has it already.
    account.write('x', null, { v: 1, edits: ['1'] }, 'MacBook')
    await syncCollection({ ...a.collection(), foreign: async () => new Set(['x']) }, a.remote(0), { all: true })
    expect(a.marks.has('x')).toBe(true)
  })
})

describe('any order of events', () => {
  /** Three computers, people editing and deleting at any moment, lost requests and answers, and time offline. */
  async function play(seed: number) {
    const { rnd, account, newId, computers } = setUp(seed, ['A', 'B', 'C'])
    let n = 0
    const made = new Set<string>()
    const thrownAway = new Set<string>()
    const someone = () => {
      const c = computers[Math.floor(rnd() * computers.length)]
      const ids = [...c.docs.keys()]
      const id = ids[Math.floor(rnd() * ids.length)]
      const r = rnd()
      if (r < 0.08) c.online = !c.online
      else if (r < 0.14) { if (!c.busy.delete(id ?? '')) c.busy.add(id ?? '') }
      else if (r < 0.26 && id) {
        // Whoever deletes something has seen what is in it.
        c.docs.get(id)!.edits.forEach((e) => thrownAway.add(e))
        c.delete(id)
      } else if (r < 0.3) {
        // A cleared browser: what was not sent yet is gone, which is not sync's doing.
        c.docs.forEach((d) => { if (![...account.rows.values()].some((x) => d.edits.every((e) => (x.data?.edits as string[] | undefined)?.includes(e)))) d.edits.forEach((e) => thrownAway.add(e)) })
        c.docs.clear()
        if (rnd() < 0.5) c.marks.clear()
      } else {
        const mark = `<${++n}>`
        made.add(mark)
        c.edit(id && r < 0.85 ? id : newId(), mark)
      }
    }
    let depth = 0
    const meanwhile = async () => {
      await Promise.resolve()
      if (depth > 2 || rnd() > 0.12) return
      depth++
      someone()
      depth--
    }
    for (const c of computers) c.meanwhile = meanwhile

    for (let round = 0; round < 25; round++) {
      if (rnd() < 0.7) someone()
      // Sometimes two of them sync at the very same time.
      const who = computers.filter(() => rnd() < 0.5)
      await Promise.all(who.map((c) => c.sync(rnd() < 0.3, 0.12)))
    }

    // Then everybody stops, comes online and lets it settle.
    for (const c of computers) { c.meanwhile = async () => {}; c.online = true; c.busy.clear() }
    for (let i = 0; i < 4; i++) for (const c of computers) await c.sync(true)
    return { computers, account, made, thrownAway }
  }

  it('never loses an edit, and every computer ends up with the same', async () => {
    let copies = 0
    for (let seed = 1; seed <= 1500; seed++) {
      const { computers: [a, b, c], account, made, thrownAway } = await play(seed)
      expect(all(b), `seed ${seed}`).toEqual(all(a))
      expect(all(c), `seed ${seed}`).toEqual(all(a))
      const there = [...account.rows.values()].filter((r) => !r.deleted).map((r) => `${r.id}:${(r.data!.edits as string[]).join('')}`).sort()
      expect(there, `seed ${seed}`).toEqual(all(a))
      const kept = new Set([...a.docs.values()].flatMap((d) => d.edits))
      const lost = [...made].filter((e) => !kept.has(e) && !thrownAway.has(e))
      expect(lost, `seed ${seed}`).toEqual([])
      copies += a.docs.size
    }
    expect(copies).toBeGreaterThan(1500)
  }, 60_000)
})

describe('fingerprints', () => {
  it('sees through key order, missing values and what a database changes', () => {
    expect(fingerprint({ a: 1, b: [1, { c: 2, d: undefined }] })).toBe(fingerprint({ b: [1, { c: 2 }], a: 1 }))
    expect(fingerprint({ a: -0, s: 'x\0y' })).toBe(fingerprint({ a: 0, s: 'xy' }))
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }))
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]))
    expect(tidy('ok 🎤 \uD83C')).toBe('ok 🎤 \uFFFD')
  })
})

describe('decide', () => {
  it('covers every combination without throwing anything away', () => {
    const mark = { print: 'P' }
    expect(decide(mark, 'P', 'P')).toBe('agree')
    expect(decide(mark, 'L', 'P')).toBe('send')
    expect(decide(mark, 'P', 'R')).toBe('take')
    expect(decide(mark, 'L', 'R')).toBe('copy')
    expect(decide(mark, '', 'P')).toBe('send')
    expect(decide(mark, 'P', '')).toBe('take')
    expect(decide(mark, '', 'R')).toBe('take')
    expect(decide(mark, 'L', '')).toBe('send')
    expect(decide(mark, null, 'P')).toBe('take')
    expect(decide(null, 'L', 'R')).toBe('copy')
    expect(decide(null, 'L', null)).toBe('send')
    expect(decide(null, null, '')).toBe('agree')
    expect(decide({ print: 'P', sent: ['S'] }, 'L', 'S')).toBe('send')
  })
})

describe('names for copies', () => {
  const day = new Date(2026, 11, 24)
  it('says where and when, once', () => {
    const once = copyTitle('Late Night Tape', 'MacBook', day)
    expect(once).toBe('Late Night Tape (from MacBook, 24 Dec)')
    expect(copyTitle(once, 'Studio PC', day)).toBe('Late Night Tape (from Studio PC, 24 Dec)')
    expect(copyTitle('Demo (acoustic)', '', day)).toBe('Demo (acoustic) (24 Dec)')
    expect(copyTitle('x'.repeat(200), 'A very long computer name that goes on', day).length).toBeLessThanOrEqual(80)
  })
})
