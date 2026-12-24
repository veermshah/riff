import { useCallback, useEffect, useState } from 'react'
import { aiAnswered, aiText } from '@shared/release'
import { SOURCES, type Place } from '@shared/readiness'
import { TEXT_MAX, TITLE_MAX, suggestVideo, type Channel, type VideoStats, type YouTubeProblem, type YouTubeResult, type YouTubeStatus } from '@shared/youtube'
import { useStudio } from '../../hooks/studio'
import type { Release } from '../../hooks/useRelease'
import { api } from '../../lib/api'
import type { Control } from '../../lib/audioJobs'
import { makeCoverVideo, type Motion } from '../../lib/coverVideo'
import { Choice, Field, Out, YesNo } from './bits'

const VIDEO = { label: 'Video', ext: ['webm'] }
const SETUP = 'https://console.cloud.google.com/auth/overview/personal'
const LIBRARY = 'https://console.cloud.google.com/apis/library/youtube.googleapis.com'
const SETUP_HELP = 'https://support.google.com/cloud/answer/15544987'
const AUDIENCE = 'https://console.cloud.google.com/auth/audience'
const many = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`

type Trouble = { problem: YouTubeProblem; error: string } | null

/** A video of the song on the person's own channel. */
export function YouTube({ release, go }: { release: Release; go: (to: Place) => void }) {
  const { project, latest, work, working } = useStudio()
  const { info, set, cover, master } = release
  const desktop = api.desktop
  const [status, setStatus] = useState<YouTubeStatus | null>(null)
  const [channel, setChannel] = useState<Channel | null>(null)
  const [stats, setStats] = useState<VideoStats[] | null>(null)
  const [trouble, setTrouble] = useState<Trouble>(null)
  const [motion, setMotion] = useState<Motion>('moving')

  const ids = info.videos.map((v) => v.id).join(' ')
  const refresh = useCallback(async () => {
    if (!desktop) return
    const now = await desktop.call('youtube:status')
    setStatus(now)
    if (!now.connected) return setChannel(null)
    const r = await desktop.call('youtube:stats', ids ? ids.split(' ') : [])
    if (r.ok) {
      setChannel(r.channel)
      setStats(r.videos)
    } else {
      setTrouble(r)
      setStatus(await desktop.call('youtube:status'))
    }
  }, [desktop, ids])
  useEffect(() => { void refresh() }, [refresh])

  const ai = aiAnswered(info.ai) ? info.ai : null
  const suggested = suggestVideo(project.title.trim() || 'Untitled', info.artist, info.guests, info.genre, project.lyrics, ai ? aiText(ai) : '')
  const video = info.video ?? suggested
  const write = (patch: Partial<typeof video>) => set({ video: { ...video, ...patch } })
  const madeWithAi = !!ai && (ai.music === true || ai.vocals === true)

  const film = async (ctl: Control, share: number) => {
    const { onProgress = () => {}, signal } = ctl
    const { audio } = await master({ signal, onProgress: (d) => onProgress(d * share * 0.25) })
    return makeCoverVideo(audio, cover!, motion, { signal, onProgress: (d) => onProgress(share * (0.25 + d * 0.75)) })
  }

  const save = () => work('Making the video…', async (ctl) => {
    const path = await api.saveFile(await film(ctl, 1), latest.current.title, VIDEO)
    return path && `Saved ${path}`
  }, true)

  /** Follow an upload to its end, and remember the video it made. */
  const upload = async (start: () => Promise<YouTubeResult<{ id: string }>>, title: string, { signal, onProgress = () => {} }: Control, from: number) => {
    const song = latest.current.id
    const stop = () => void desktop!.call('youtube:cancelUpload')
    const off = desktop!.on('youtube:progress', (p) => onProgress(from + p.done * (1 - from)))
    signal?.addEventListener('abort', stop, { once: true })
    try {
      const r = await start()
      if (!r.ok) {
        setTrouble(r.problem === 'cancelled' ? null : r)
        return r.problem === 'cancelled' ? 'Stopped. Nothing was put on YouTube.' : r.error
      }
      // Another song may have been opened while this one went up.
      if (latest.current.id !== song) return `“${title}” is on your channel, and only you can see it.`
      set({ videos: [...latest.current.release.videos.filter((v) => v.id !== r.id), { id: r.id, title, at: Date.now() }] })
      return 'It’s on your channel, and only you can see it.'
    } finally {
      off()
      signal?.removeEventListener('abort', stop)
      setStatus(await desktop!.call('youtube:status'))
    }
  }
  const send = () => work('Making the video and uploading it…', async (ctl) => {
    setTrouble(null)
    const bytes = await film(ctl, 0.6)
    ctl.signal?.throwIfAborted()
    const details = { title: video.title, description: video.text, tags: video.tags.split(','), madeWithAi, forKids: info.forKids === true }
    return upload(() => desktop!.call('youtube:upload', { bytes, type: 'video/webm', details }), video.title, ctl, 0.6)
  }, true)
  const goOn = () => work('Uploading the rest…', async (ctl) => {
    setTrouble(null)
    return upload(() => desktop!.call('youtube:resume'), status?.paused?.title ?? video.title, ctl, 0)
  }, true)
  const giveUp = async () => {
    await desktop!.call('youtube:cancelUpload')
    setTrouble(null)
    setStatus(await desktop!.call('youtube:status'))
  }

  const odd = /[<>]/.test(video.title + video.text)
  const missing = !cover ? <button onClick={() => go('cover')}>Make a cover first</button>
    : !project.slots.length ? <span>There is no song to film yet.</span>
      : null
  const unanswered = !ai ? <button onClick={() => go('ai')}>Answer the AI questions first</button> : info.forKids === null ? <span>Say above whether it’s made for children.</span> : !video.title.trim() ? <span>Give the video a title.</span> : null

  return (
    <div className="rel-details">
      <section>
        <h3>YouTube</h3>
        <p>Riff makes a video from your cover and your finished song, and puts it on your own channel where only you can see it. You make it public yourself. The version in the YouTube Music app is a different thing: your distributor sends that one.</p>
        {!desktop ? (
          <p>Uploading needs the <strong>desktop app</strong>, because your YouTube sign-in is kept safe there. Here you can save the video and upload it yourself at <Out href="https://studio.youtube.com">YouTube Studio</Out>.</p>
        ) : !status ? null : !status.client ? (
          <Setup onDone={refresh} />
        ) : (
          <Connection status={status} channel={channel} onChange={refresh} setTrouble={setTrouble} />
        )}
        {trouble?.error && <Help trouble={trouble} />}
        {status?.paused && !working && (
          <div className="setup-row rel-box">
            <span>“{status.paused.title}” {status.paused.done ? `is ${Math.round(status.paused.done * 100)}% uploaded.` : 'is waiting to be uploaded.'}</span>
            <button className="primary" disabled={!status.connected} onClick={() => void goOn()}>Continue the upload</button>
            <button onClick={() => void giveUp()}>Drop it</button>
          </div>
        )}
      </section>

      {info.videos.length > 0 && desktop && <Uploaded release={release} stats={stats} onRefresh={refresh} />}

      <section>
        <h3>The video</h3>
        <div className="setup-row">
          <Choice label="Picture" value={motion} options={[['moving', 'Moves with the music'], ['still', 'Stands still']]} onChange={setMotion} />
          <span>{motion === 'moving' ? 'Your cover on printed dots that swell with the song.' : 'The same picture all the way. Quicker to make and to upload.'}</span>
        </div>
        <Field label="Title" hint={`${video.title.length} of ${TITLE_MAX}`} wide>{(a) => <input {...a} value={video.title} maxLength={TITLE_MAX} onChange={(e) => write({ title: e.target.value })} />}</Field>
        <Field label="Description" wide hint={odd ? 'YouTube doesn’t accept < and >, so Riff replaces them.' : undefined}>{(a) => <textarea {...a} rows={7} value={video.text} maxLength={TEXT_MAX} onChange={(e) => write({ text: e.target.value })} />}</Field>
        <Field label="Tags" hint="Put a comma between them. They matter little for being found." wide>{(a) => <input {...a} value={video.tags} maxLength={1000} onChange={(e) => write({ tags: e.target.value })} />}</Field>
        {info.video && <div><button className="link" onClick={() => set({ video: null })}>Go back to what Riff suggests</button></div>}
        <div className="rel-ai">
          <div><span>Made for children?</span><YesNo label="Is this video made for children?" value={info.forKids} onChange={(forKids) => set({ forKids })} /></div>
        </div>
        <p>
          {ai ? <>YouTube asks if AI made something in it. Riff answers <strong>{madeWithAi ? 'yes' : 'no'}</strong>, from what you said in the details. {madeWithAi && 'YouTube may show a label for it. That doesn’t limit who sees the video or what it can earn.'}</> : 'YouTube asks if AI made something in it. Riff fills that in once you have answered the AI questions in the details.'}{' '}
          <Out href={SOURCES.youtubeAi}>What YouTube says about it</Out>
        </p>
        <div className="setup-row">
          {missing ?? (
            <>
              {desktop && status?.connected && (unanswered ?? <button className="primary" disabled={!!working} onClick={() => void send()}>Make the video and upload it</button>)}
              <button className={desktop ? '' : 'primary'} disabled={!!working} onClick={() => void save()}>Save the video as a file</button>
              {desktop && status && !status.connected && <span>Connect your channel above to upload it from here.</span>}
            </>
          )}
        </div>
      </section>
    </div>
  )
}

function Connection({ status, channel, onChange, setTrouble }: { status: YouTubeStatus; channel: Channel | null; onChange: () => Promise<void>; setTrouble: (t: Trouble) => void }) {
  const [waiting, setWaiting] = useState(false)
  const desktop = api.desktop!
  const connect = async () => {
    setTrouble(null)
    setWaiting(true)
    const r = await desktop.call('youtube:connect')
    setWaiting(false)
    if (!r.ok) setTrouble(r)
    await onChange()
  }
  const leave = async (all: boolean) => {
    setTrouble(null)
    const { confirmed } = await desktop.call('youtube:disconnect', all)
    if (!confirmed) setTrouble({ problem: 'failed', error: 'Riff forgot the connection, but couldn’t tell Google. Remove Riff at myaccount.google.com/connections too.' })
    await onChange()
  }
  if (waiting) return <div className="setup-row"><span role="status"><span className="spinner" /> Finish signing in in your browser, then come back here.</span><button onClick={() => void desktop.call('youtube:cancelConnect')}>Cancel</button></div>
  if (!status.connected) {
    return (
      <>
        <div className="setup-row">
          <button className="primary" onClick={() => void connect()}>Connect your channel</button>
          <span>Your browser opens. Choose the Google account of your channel, and leave both boxes ticked.</span>
        </div>
        <div><button className="link" onClick={() => void leave(true)}>Use another Google client</button></div>
      </>
    )
  }
  return (
    <div className="setup-row rel-box">
      <span>
        <strong>{channel?.name ?? 'Your channel'}</strong>
        {channel && <><br />{channel.subscribers === null ? 'Subscribers hidden' : many(channel.subscribers, 'subscriber')}, {many(channel.views, 'view')}, {many(channel.videos, 'video')}</>}
      </span>
      <button onClick={() => void leave(false)}>Disconnect</button>
    </div>
  )
}

const JSON_FILE = { label: 'Google client', ext: ['json'] }

/** Getting a Google client of one's own, once. */
function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const [said, setSaid] = useState('')
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const keep = async (client: { file: string } | { id: string; secret: string }) => {
    const r = await api.desktop!.call('youtube:client', client)
    setSaid(r.ok ? '' : r.error)
    if (r.ok) await onDone()
  }
  const pick = async () => {
    const f = await api.openFile(JSON_FILE)
    if (f) await keep({ file: new TextDecoder().decode(f.bytes) })
  }
  return (
    <>
      <p><strong>Once, about five minutes, free.</strong> Google doesn’t let an open app like Riff bring its own key to YouTube, so you make one for yourself. It only works for you, and it stays on this computer.</p>
      <ol className="rel-how">
        <li>Open <Out href={SETUP}>Google’s setup page</Out> and sign in with the Google account of your YouTube channel. Google makes a project for you.</li>
        <li>Under “Application type”, choose <strong>Desktop app</strong>. Leave the box about an AI-powered agent empty. Agree to the terms and press <strong>Continue</strong>.</li>
        <li>Press <strong>Download JSON</strong>. Google shows the secret only this once.</li>
        <li>Open <Out href={LIBRARY}>YouTube Data API v3</Out>, check that the same project is chosen at the top, and press <strong>Enable</strong>.</li>
        <li>Give Riff the file you downloaded. Then delete it from your downloads.</li>
      </ol>
      <div className="setup-row"><button className="primary" onClick={() => void pick()}>Choose the downloaded file</button></div>
      {said && <p className="rel-trouble" role="alert">{said}</p>}
      <details className="fold">
        <summary>Paste the ID and secret instead</summary>
        <form className="rel-grid" onSubmit={(e) => { e.preventDefault(); void keep({ id, secret }) }}>
          <Field label="Client ID">{(a) => <input {...a} value={id} spellCheck={false} autoComplete="off" onChange={(e) => setId(e.target.value)} />}</Field>
          <Field label="Client secret">{(a) => <input {...a} type="password" value={secret} autoComplete="off" onChange={(e) => setSecret(e.target.value)} />}</Field>
          <div><button type="submit" disabled={!id || !secret}>Use these</button></div>
        </form>
      </details>
      <details className="fold">
        <summary>You already have a Google project</summary>
        <p>A client of the type “Desktop app” from an older project works too. If that project is still marked as “Testing”, Google ends the connection every seven days. Press “Publish app” on its <Out href={AUDIENCE}>Audience page</Out> to stop that; Google then shows a warning that the app isn’t verified, which is right, because it is yours. The steps above avoid both. <Out href={SETUP_HELP}>Google’s explanation</Out></p>
      </details>
    </>
  )
}

function Help({ trouble }: { trouble: NonNullable<Trouble> }) {
  return (
    <p className="rel-trouble" role="alert">
      {trouble.error}{' '}
      {trouble.problem === 'not-enabled' && <Out href={LIBRARY}>Open YouTube Data API v3</Out>}
      {trouble.problem === 'no-channel' && <Out href="https://www.youtube.com/create_channel">Open YouTube</Out>}
      {trouble.problem === 'limit' && <Out href="https://www.youtube.com/verify">Verify your phone number</Out>}
      {trouble.problem === 'refused' && <Out href="https://studio.youtube.com">Open YouTube Studio</Out>}
    </p>
  )
}

function Uploaded({ release: { info, set }, stats, onRefresh }: { release: Release; stats: VideoStats[] | null; onRefresh: () => Promise<void> }) {
  const only = info.videos.length === 1 && stats?.[0]?.privacy !== 'public'
  return (
    <section>
      <h3>On your channel</h3>
      <ul className="rel-list">
        {info.videos.map((v) => {
          const s = stats?.find((x) => x.id === v.id)
          return (
            <li key={v.id} className="rel-video">
              <div>
                <strong>{s?.title ?? v.title}</strong>
                <p>{s ? `${s.privacy === 'private' ? 'Only you can see it' : s.privacy === 'unlisted' ? 'Everyone with the link can see it' : 'Public'}. ${many(s.views, 'view')}, ${many(s.likes, 'like')}, ${many(s.comments, 'comment')}.` : stats ? 'YouTube doesn’t show this video on the connected channel. It may have been deleted.' : 'Connect your channel to see how it is doing.'}</p>
              </div>
              <Out href={`https://studio.youtube.com/video/${v.id}/edit`}>Open in YouTube Studio</Out>
              {stats && !s && <button onClick={() => set({ videos: info.videos.filter((x) => x.id !== v.id) })}>Take it off this list</button>}
            </li>
          )
        })}
      </ul>
      {only && (
        <p>To let people see it, open it in YouTube Studio, watch it once, and change “Visibility” to Public. If YouTube doesn’t let you, save the video as a file and upload that in YouTube Studio instead: Google’s pages disagree about videos that an app uploaded. <Out href="https://developers.google.com/youtube/v3/revision_history">The newest one says it works</Out>, <Out href="https://support.google.com/youtube/answer/7300965">an older one says it doesn’t</Out>.</p>
      )}
      <div><button onClick={() => void onRefresh()}>Refresh the numbers</button></div>
    </section>
  )
}
