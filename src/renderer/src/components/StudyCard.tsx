import type { Study } from '@shared/study'

const site = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** What Riff looked up about the music that was named: real tempos, keys and chords, and where they come from. */
export function StudyCard({ study, onForget }: { study: Study; onForget: () => void }) {
  return (
    <details className="study">
      <summary>What I looked up{study.about ? `: ${study.about}` : ''}</summary>
      {study.songs.length > 0 && (
        <ul className="study-songs">
          {study.songs.map((s) => (
            <li key={`${s.title}${s.artist}`}>
              <strong>{s.title}</strong>
              <span>{[s.bpm && `${s.bpm} BPM`, s.key].filter(Boolean).join(', ')}</span>
              {s.chords && <p>{s.chords}</p>}
              {s.notes && <p>{s.notes}</p>}
            </li>
          ))}
        </ul>
      )}
      {study.habits.length > 0 && (
        <>
          <h4>What they share</h4>
          <ul className="study-habits">{study.habits.map((h) => <li key={h}>{h}</li>)}</ul>
        </>
      )}
      <p className="study-from">
        {study.sources.length > 0 && <>From {study.sources.slice(0, 6).map((s, i) => <span key={s.url}>{i > 0 && ', '}<a href={s.url} target="_blank" rel="noreferrer" title={s.title || undefined}>{site(s.url)}</a></span>)}. </>}
        An AI gathered this from the web, so check what matters to you. Your song borrows the feel, not the songs. <button className="link" onClick={onForget}>Forget this</button>
      </p>
    </details>
  )
}
