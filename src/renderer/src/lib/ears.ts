import type { EarJobs } from './earsWorker'

let worker: Worker | null = null
let nextId = 1
const waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>()

function getWorker(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./earsWorker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result: never; error?: string }>) => {
    const w = waiting.get(e.data.id)
    waiting.delete(e.data.id)
    if (e.data.ok) w?.resolve(e.data.result)
    else w?.reject(new Error(e.data.error))
  }
  worker.onerror = () => {
    worker?.terminate()
    worker = null
    for (const w of waiting.values()) w.reject(new Error('Riff could not listen to that. Try again.'))
    waiting.clear()
  }
  return worker
}

/** Listen to something off the main thread. Audio is handed over for good, so pass copies of what is still needed. */
export function listen<K extends keyof EarJobs>(job: K, arg: EarJobs[K][0], hand: Transferable[] = []): Promise<EarJobs[K][1]> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    waiting.set(id, { resolve, reject })
    getWorker().postMessage({ id, job, arg }, hand)
  })
}
