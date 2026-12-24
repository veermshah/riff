import { useEffect, useRef, useState } from 'react'
import { lufs } from '@shared/loudness'
import { explainMaster, explainMix, MARGIN, type MasterSettings } from '@shared/master'
import { useStudio } from '../../hooks/studio'
import type { MixCheck } from '../../hooks/useMixCheck'

const FLOOR = -40
const TOP = -4
const place = (v: number) => Math.max(0, Math.min(1, (v - FLOOR) / (TOP - FLOOR)))
const num = (v: number) => (Number.isFinite(v) && v > -60 ? v.toFixed(1).replace('-', '−') : '–')

const TARGETS: { name: string; settings: MasterSettings }[] = [
  { name: 'Spotify, YouTube, Tidal (−14)', settings: { target: -14, ceiling: -1 } },
  { name: 'Apple Music (−16)', settings: { target: -16, ceiling: -1 } },
  // Spotify asks for more room under the ceiling when a master is louder than it plays.
  { name: 'Loud, for clubs and SoundCloud (−10)', settings: { target: -10, ceiling: -2 } }
]

/** How loud the song is now, how loud it will be, and what that means. */
export function MasterPanel({ mix, mastered, onMastered }: { mix: MixCheck; mastered: boolean; onMastered: (on: boolean) => void }) {
  const { project, edit, player, working } = useStudio()
  const { check, stale } = mix
  const [now, setNow] = useState({ loud: -Infinity, peak: -Infinity, cut: 0 })
  const bar = useRef<HTMLDivElement>(null)
  const { engine } = player
  const { master } = project

  useEffect(() => {
    if (!engine) return
    // Loudness as streaming services see it: the last three seconds.
    let last: number[] = []
    let peaks: number[] = []
    let n = 0
    return engine.output.onNews(({ power, top, cut }) => {
      last = [...last.slice(-29), power]
      peaks = [...peaks.slice(-29), top]
      const loud = lufs(last.reduce((a, b) => a + b, 0) / last.length)
      if (bar.current) bar.current.style.transform = `scaleX(${place(loud)})`
      if (n++ % 5 === 0) setNow({ loud, peak: 20 * Math.log10(Math.max(...peaks, 1e-6)), cut })
    })
  }, [engine])

  useEffect(() => {
    engine?.output.polish(mastered && check ? check.report.polish : null, master.ceiling - MARGIN)
  }, [engine, mastered, check, master.ceiling])
  // Other tabs hear the plain mix.
  useEffect(() => () => engine?.output.polish(null), [engine])

  const chosen = TARGETS.findIndex((t) => t.settings.target === master.target && t.settings.ceiling === master.ceiling)
  const words = check && !stale ? [...(mastered ? [] : [explainMix(check.report.before, master)]), ...explainMaster(check.report, master)] : null

  return (
    <section className="master-panel" aria-label="Loudness">
      <div className="master-now">
        <div className="loud-track" role="img" aria-label={`Loudness now ${num(now.loud)} LUFS, true peak ${num(now.peak)} dB`}>
          <div className="loud-bar" ref={bar} />
          <div className="loud-mark" style={{ left: `${place(master.target) * 100}%` }}><span>{master.target === -14 ? 'Spotify' : 'Target'} {String(master.target).replace('-', '−')}</span></div>
        </div>
        <dl>
          <div><dt>Now</dt><dd>{player.playing ? num(now.loud) : '–'} <small>LUFS</small></dd></div>
          <div><dt>Peak</dt><dd className={player.playing && now.peak > 0 && !mastered ? 'hot' : ''}>{player.playing ? num(now.peak) : '–'} <small>dB</small></dd></div>
        </dl>
      </div>
      <div className="master-song">
        <table>
          <thead><tr><th scope="col">Whole song</th><th scope="col">Your mix</th><th scope="col">Mastered</th></tr></thead>
          <tbody className={stale ? 'stale' : ''}>
            <tr><th scope="row">Loudness</th><td>{check ? num(check.report.before.integrated) : '–'}</td><td>{check ? num(check.report.after.integrated) : '–'} <small>LUFS</small></td></tr>
            <tr><th scope="row">True peak</th><td>{check ? num(check.report.before.truePeak) : '–'}</td><td>{check ? num(check.report.after.truePeak) : '–'} <small>dBTP</small></td></tr>
          </tbody>
        </table>
        <div className="master-actions">
          <button disabled={!!working} onClick={() => void mix.run()}>{check ? 'Measure again' : 'Measure the whole song'}</button>
          <div className="seg" role="group" aria-label="What you hear">
            <button className={mastered ? '' : 'on'} aria-pressed={!mastered} onClick={() => onMastered(false)}>Mix</button>
            <button className={mastered ? 'on' : ''} aria-pressed={mastered} disabled={!!working} title="Hear the song as the finished file will sound" onClick={() => onMastered(true)}>Mastered</button>
          </div>
        </div>
      </div>
      <div className="master-words">
        {words ? words.map((w) => <p key={w}>{w}</p>)
          : check ? <p>You changed the mix since it was measured. Measure again to see where it stands.</p>
          : <p>Songs on Spotify play at −14 LUFS, with peaks under −1 dB. Riff brings yours there when you export. Measure the song to see how far it has to go.</p>}
        {check && !stale && check.report.limited > 0.5 && <p className="master-detail">The limiter held back the highest peak by {check.report.limited.toFixed(1)} dB, and loud moments by about {check.report.strain.toFixed(1)} dB.</p>}
        <label className="master-target">Master for
          <select value={chosen} onChange={(e) => { const t = TARGETS[+e.target.value]; if (t) edit((p) => ({ ...p, master: t.settings })) }}>
            {chosen < 0 && <option value={-1}>{master.target} LUFS, {master.ceiling} dB</option>}
            {TARGETS.map((t, i) => <option key={t.name} value={i}>{t.name}</option>)}
          </select>
        </label>
      </div>
    </section>
  )
}
