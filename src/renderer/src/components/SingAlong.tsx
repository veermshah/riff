import { useMemo, useState, useEffect } from 'react'
import type { Project } from '@shared/project'
import { timeLyrics } from '@shared/lyricTiming'
import type { Player } from '../hooks/usePlayer'

/** The words in time with the music: the line to sing now, and the ones coming up. */
export function SingAlong({ project, player }: { project: Project; player: Player }) {
  const lines = useMemo(() => timeLyrics(project), [project])
  const [at, setAt] = useState(-1)
  const { engine, position, cursor, playing } = player

  useEffect(() => {
    const look = () => {
      const pos = position()
      const step = pos < 0 ? cursor : pos
      // Move on a little early, so there is time to read.
      let i = lines.findIndex((l) => step < l.to - 2)
      if (i < 0) i = lines.length
      setAt(i)
    }
    look()
    return engine?.onFrame(look)
  }, [engine, position, cursor, lines, playing])

  if (!lines.length) return null
  return (
    <div className="singalong" aria-live="off">
      {lines.slice(at, at + 3).map((l, i) => <p key={at + i} className={i === 0 ? 'now' : ''}>{l.text}</p>)}
      {at >= lines.length && <p className="now">♪</p>}
    </div>
  )
}
