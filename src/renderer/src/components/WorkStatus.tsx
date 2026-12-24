import { useEffect, useState, type RefObject } from 'react'

export interface Job {
  abort: AbortController
  /** Whether it can be stopped half way. */
  cancel: boolean
  /** 0..1, or -1 while there is nothing to say. */
  done: number
}

/** The slow job in progress, how far it is, and a way out. */
export function WorkStatus({ label, job }: { label: string; job: RefObject<Job | null> }) {
  const [done, setDone] = useState(-1)
  useEffect(() => {
    const id = window.setInterval(() => setDone(job.current?.done ?? -1), 200)
    return () => window.clearInterval(id)
  }, [job])
  return (
    <div className="status" role="status">
      <span className="spinner" /> {label}{done >= 0 && ` ${Math.min(99, Math.floor(done * 100))}%`}
      {job.current?.cancel && <button className="link" onClick={() => job.current?.abort.abort()}>Cancel</button>}
    </div>
  )
}
