import type { Store } from '../../src/renderer/src/lib/db'

// The browser's database, in memory. It hangs off globalThis so that several
// "tabs", each with modules of their own, share it as they would in a browser.

const g = globalThis as { riffDbs?: Map<string, Map<string, unknown>> }
export const dbs = (g.riffDbs ??= new Map())

export function store<T>(db: { name: string }, name: string): Store<T> {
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
