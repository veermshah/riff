import { aiAnswered, aiText } from '@shared/release'
import { useStudio } from '../../hooks/studio'
import type { Release } from '../../hooks/useRelease'
import { api } from '../../lib/api'
import { encodeAudio, FORMATS } from '../../lib/encode'
import { Copy, Out } from './bits'

const UPLOAD = 'https://soundcloud.com/upload'

/** SoundCloud doesn't let an app like Riff upload, so Riff gets everything ready to do it by hand. */
export function SoundCloud({ release }: { release: Release }) {
  const { project, latest, work, working } = useStudio()
  const { info, cover, master } = release
  const title = project.title.trim()
  const about = [info.guests.length ? `With ${info.guests.join(' and ')}.` : '', aiAnswered(info.ai) ? aiText(info.ai) : '', project.lyrics.trim() && `Lyrics\n\n${project.lyrics.trim()}`].filter(Boolean).join('\n\n')
  const fields: [string, string][] = [['Title', title], ['Artist', info.artist.trim()], ['Genre', info.genre], ['Description', about], ...(info.isrc ? [['ISRC', info.isrc] as [string, string]] : [])]

  const song = () => work('Making the file for SoundCloud…', async (ctl) => {
    const { onProgress = () => {}, signal } = ctl
    const p = latest.current
    const { audio } = await master({ signal, onProgress: (d) => onProgress(d * 0.8) })
    const file = await encodeAudio(audio, 'flac', { tags: { title: p.title, artist: p.release.artist }, signal, onProgress: (d) => onProgress(0.8 + d * 0.2) })
    const path = await api.saveFile(file, `${p.title} for SoundCloud`, FORMATS.flac)
    return path && `Saved ${path}`
  }, true)
  const picture = () => work('Saving the cover…', async () => {
    const path = await api.saveFile(new Uint8Array(await cover!.file.arrayBuffer()), `${title} cover`, { label: 'JPG picture', ext: ['jpg'] })
    return path && `Saved ${path}`
  })

  return (
    <section>
      <h3>SoundCloud</h3>
      <p>SoundCloud only lets paying members connect apps, and not apps that upload to other places too. Uploading it yourself is free and takes two minutes.</p>
      <ol className="rel-form">
        <li>
          <strong>Save the song and the cover</strong>
          <div className="setup-row">
            <button className="primary" disabled={!!working || !project.slots.length} onClick={() => void song()}>Save the song</button>
            {cover && <button disabled={!!working} onClick={() => void picture()}>Save the cover</button>}
          </div>
        </li>
        <li><strong>Open <Out href={UPLOAD}>SoundCloud’s upload page</Out></strong><p>Log in and choose the file you saved.</p></li>
        <li>
          <strong>Copy the details across</strong>
          <dl>
            {fields.map(([label, value]) => (
              <div key={label}><dt>{label}</dt><dd className="long">{value || <em>Not filled in yet</em>}</dd>{value && <Copy text={value} label={label} />}</div>
            ))}
          </dl>
        </li>
        <li><strong>Choose who can hear it</strong><p>Start with Private, listen once, then switch it to Public.</p></li>
      </ol>
      <p>Your distributor can send the song to SoundCloud too. Choose one of the two ways, or it will be there twice.</p>
    </section>
  )
}
