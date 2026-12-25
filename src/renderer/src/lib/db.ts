// A small key-value layer over IndexedDB. Every call is guarded: without
// storage (private windows) the app still works for this session.

export interface Store<T> {
  get(key: string): Promise<T | null>
  put(key: string, value: T): Promise<boolean>
  delete(key: string): Promise<boolean>
  keys(): Promise<string[]>
  all(): Promise<T[]>
  /** Like `all`, but null when the storage can't be read, for when "nothing there" would be a dangerous answer. */
  tryAll(): Promise<T[] | null>
  /**
   * Look and write in one go, with nothing able to get in between. Give back what
   * to store, null to delete, or undefined to leave it. Resolves to whether that worked.
   */
  change(key: string, to: (now: T | null) => T | null | undefined): Promise<boolean>
}

const opened = new Map<string, Promise<IDBDatabase | null>>()

function open(name: string, version: number, stores: string[]): Promise<IDBDatabase | null> {
  let p = opened.get(name)
  if (!p) {
    p = new Promise((resolve) => {
      try {
        const req = indexedDB.open(name, version)
        req.onupgradeneeded = () => {
          for (const s of stores) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s)
        }
        req.onsuccess = () => {
          // Step aside when another tab brings a newer version of the app.
          req.result.onversionchange = () => { req.result.close(); opened.delete(name) }
          resolve(req.result)
        }
        req.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
    opened.set(name, p)
  }
  return p
}

export function store<T>(db: { name: string; version: number; stores: string[] }, storeName: string): Store<T> {
  async function run<R>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<R>): Promise<{ value: R } | null> {
    const d = await open(db.name, db.version, db.stores)
    if (!d) return null
    return new Promise((resolve) => {
      try {
        const tx = d.transaction(storeName, mode)
        const req = fn(tx.objectStore(storeName))
        // A write only counts once the whole transaction has landed.
        if (mode === 'readwrite') tx.oncomplete = () => resolve({ value: req.result })
        else req.onsuccess = () => resolve({ value: req.result })
        tx.onerror = tx.onabort = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }
  return {
    get: async (key) => (await run<T>('readonly', (s) => s.get(key)))?.value ?? null,
    put: async (key, value) => !!(await run('readwrite', (s) => s.put(value, key))),
    delete: async (key) => !!(await run('readwrite', (s) => s.delete(key))),
    keys: async () => ((await run('readonly', (s) => s.getAllKeys()))?.value ?? []).map(String),
    all: async () => (await run<T[]>('readonly', (s) => s.getAll()))?.value ?? [],
    tryAll: async () => (await run<T[]>('readonly', (s) => s.getAll()))?.value ?? null,
    change: async (key, to) => !!(await run('readwrite', (s) => {
      const read = s.get(key) as IDBRequest<T | undefined>
      read.onsuccess = () => {
        const next = to(read.result ?? null)
        if (next === null) s.delete(key)
        else if (next !== undefined) s.put(next, key)
      }
      return read
    }))
  }
}
