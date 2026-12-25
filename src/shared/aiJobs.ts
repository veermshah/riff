// Runs AI jobs. The desktop app's main process and the web build both use
// this, so there is one place that knows how each job is started and stopped.

import type { AiAuth } from './claude'
import { writeLyrics } from './lyrics'
import { planSong } from './planSong'
import { normalizeProject } from './project'
import { reviewSong } from './review'
import { composeSong } from './songwriter'
import { describeSound } from './style'
import type { AiJob, AiJobs, AiProgress } from './ipc'

type Runner<J extends AiJob> = (ai: Parameters<typeof composeSong>[0], req: AiJobs[J][0], stage: (text: string) => void) => Promise<AiJobs[J][1]>

const RUN: { [J in AiJob]: Runner<J> } = {
  composeSong: (ai, req, stage) => composeSong(ai, { ...req, project: normalizeProject(req.project) }, stage),
  writeLyrics,
  planSong,
  describeSound: (ai, req) => describeSound(ai, req),
  reviewSong: (ai, req) => reviewSong(ai, { ...req, project: normalizeProject(req.project) })
}

export class AiRunner {
  private active = new Map<AiJob, AbortController>()

  constructor(
    private auth: () => Promise<AiAuth | null>,
    private emit: (p: AiProgress) => void
  ) {}

  async run<J extends AiJob>(job: J, req: AiJobs[J][0]): Promise<AiJobs[J][1]> {
    if (!Object.hasOwn(RUN, job)) return { ok: false, error: 'Riff does not know how to do that.' }
    const auth = await this.auth()
    if (!auth) return { ok: false, error: 'Connect an AI in Settings first.' }
    this.cancel(job)
    const ctrl = new AbortController()
    this.active.set(job, ctrl)
    let chars = 0
    let stage: string | undefined
    const report = () => {
      if (this.active.get(job) === ctrl) this.emit({ job, chars, stage })
    }
    try {
      const run = RUN[job] as Runner<J>
      return await run(
        { auth, signal: ctrl.signal, onProgress: (n) => { chars = n; report() } },
        req,
        (text) => { stage = text; report() }
      )
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    } finally {
      if (this.active.get(job) === ctrl) this.active.delete(job)
    }
  }

  cancel(job: AiJob) {
    this.active.get(job)?.abort()
    this.active.delete(job)
  }
}
