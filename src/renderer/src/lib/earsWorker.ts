// Listening takes a while, so it happens here and the page stays quick.
import { heardNotes } from '@shared/hum'

export interface EarJobs {
  hum: [{ samples: Float32Array; sampleRate: number }, ReturnType<typeof heardNotes>]
}

const RUN: { [K in keyof EarJobs]: (arg: EarJobs[K][0]) => EarJobs[K][1] } = {
  hum: ({ samples, sampleRate }) => heardNotes(samples, sampleRate)
}

self.onmessage = (e: MessageEvent<{ id: number; job: keyof EarJobs; arg: EarJobs[keyof EarJobs][0] }>) => {
  const { id, job, arg } = e.data
  const post = (m: unknown) => (self as unknown as Worker).postMessage(m)
  try {
    post({ id, ok: true, result: RUN[job](arg as never) })
  } catch (err) {
    post({ id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}
