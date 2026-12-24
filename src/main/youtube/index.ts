import { BrowserWindow } from 'electron'
import { readChannel, readVideos, videoResource, type Channel, type YouTubeResult } from '@shared/youtube'
import { emit, handle } from '../desktop'
import { YouTubeError } from './google'
import { cancelConnect, connect, disconnect, get, hasClient, isConnected, setClient } from './session'
import { send, type Upload } from './upload'

const MOST = 2 ** 31 - 1

async function answer<T extends object>(job: () => Promise<T>): Promise<YouTubeResult<T>> {
  try {
    return { ok: true, ...(await job()) }
  } catch (err) {
    if (err instanceof YouTubeError) return { ok: false, problem: err.problem, error: err.message }
    // The message could hold an address with a token in it, so only the kind is logged.
    console.error('YouTube:', err instanceof Error ? err.name : 'unknown error')
    return { ok: false, problem: 'failed', error: 'Something went wrong. Try again.' }
  }
}

async function channel(): Promise<Channel> {
  const c = readChannel(await get('channels?part=snippet,statistics&mine=true'))
  if (!c) throw new YouTubeError('no-channel', 'This Google account has no YouTube channel yet. Open YouTube, choose “Create a channel”, then try again.')
  return c
}

/** The upload that is running or waiting. Kept in memory only: it ends with the app. */
let upload: Upload | null = null
let running: AbortController | null = null

handle('youtube:status', () => ({
  client: hasClient(),
  connected: isConnected(),
  paused: upload && !running ? { title: upload.resource.snippet.title, done: upload.sent / upload.bytes.length } : null
}))

handle('youtube:client', (client) => answer(async () => {
  setClient(client)
  return {}
}))

handle('youtube:connect', () => answer(async () => {
  await connect()
  BrowserWindow.getAllWindows()[0]?.focus()
  return { channel: await channel() }
}))
handle('youtube:cancelConnect', () => cancelConnect())
handle('youtube:disconnect', async (all) => {
  running?.abort()
  upload = null
  return { confirmed: await disconnect(all === true) }
})

handle('youtube:stats', (ids) => answer(async () => {
  const mine = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && /^[\w-]{6,20}$/.test(id)).slice(0, 50)
  const [c, videos] = await Promise.all([channel(), mine.length ? get(`videos?part=snippet,status,statistics&id=${mine.join(',')}`).then(readVideos) : []])
  return { channel: c, videos }
}))

async function run(): Promise<{ id: string }> {
  if (running) throw new YouTubeError('busy', 'Another video is still being uploaded.')
  if (!upload) throw new YouTubeError('failed', 'There is no upload to continue. Start again.')
  const mine = new AbortController()
  running = mine
  try {
    const id = await send(upload, { signal: mine.signal, onProgress: (p) => emit('youtube:progress', p) })
    upload = null
    return { id }
  } catch (err) {
    // These can go on later with the same video: after a pause, or once the person has fixed something.
    const keep = err instanceof YouTubeError && ['paused', 'expired', 'signed-out', 'offline', 'quota', 'limit', 'busy', 'not-enabled', 'no-channel'].includes(err.problem)
    if (!keep) upload = null
    throw err
  } finally {
    running = null
  }
}

const isVideo = (b: Uint8Array) => (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) || (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70)

handle('youtube:upload', (video) => answer(async () => {
  if (running) throw new YouTubeError('busy', 'Another video is still being uploaded.')
  const bytes = video?.bytes
  if (!(bytes instanceof Uint8Array) || bytes.length < 1000 || bytes.length > MOST || !isVideo(bytes)) throw new YouTubeError('refused', 'That isn’t a video Riff can upload.')
  upload = { bytes, type: video.type === 'video/mp4' ? 'video/mp4' : 'video/webm', resource: videoResource(video.details), address: '', sent: 0 }
  return run()
}))
handle('youtube:resume', () => answer(run))
handle('youtube:cancelUpload', () => {
  running?.abort()
  upload = null
})
