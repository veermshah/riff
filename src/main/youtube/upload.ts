// A resumable upload: the video goes up in pieces, and when the connection
// drops Riff asks YouTube how much has arrived and goes on from there.
// https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol

import { videoResource } from '@shared/youtube'
import { YouTubeError } from './google'
import { ask, at, refused } from './session'

/** YouTube wants multiples of 256 KB. Small enough to see it move on a slow line. */
const PIECE = 4 * 256 * 1024
const TRIES = 6

export interface Upload {
  bytes: Uint8Array
  type: string
  resource: ReturnType<typeof videoResource>
  /** Where YouTube wants the pieces; empty before it has said so. */
  address: string
  sent: number
}

interface Options {
  signal: AbortSignal
  onProgress: (p: { done: number; waiting: boolean }) => void
  /** The first pause before trying again, ms. */
  pause?: number
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(new YouTubeError('cancelled', '')) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
})

/** 'offline' is worth trying again by itself; `after` is how long YouTube wants to be left alone, seconds. */
async function trouble(res: Response): Promise<YouTubeError> {
  if (res.status === 429 || res.status >= 500) return Object.assign(new YouTubeError('offline', ''), { after: Number(res.headers.get('retry-after')) || 0 })
  return refused(res)
}

/** Ask for a place to put the video. */
async function begin(u: Upload, signal: AbortSignal) {
  const res = await ask(`${at.upload}?uploadType=resumable&part=snippet,status`, {
    method: 'POST', signal, body: JSON.stringify(u.resource),
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(u.bytes.length), 'X-Upload-Content-Type': u.type }
  })
  if (!res.ok) throw await trouble(res)
  const address = res.headers.get('location') ?? ''
  // The video, and the right to add to it, only go to the service that was asked.
  if (URL.parse(address)?.origin !== new URL(at.upload).origin) throw new YouTubeError('failed', 'YouTube sent back something Riff doesn’t understand. Try again.')
  u.address = address
  u.sent = 0
}

/** Send a piece, or with no piece ask how much has arrived. Returns the finished video, or null when there is more to do. */
async function put(u: Upload, piece: Uint8Array | null, signal: AbortSignal): Promise<{ id?: unknown; status?: { privacyStatus?: unknown } } | null> {
  const total = u.bytes.length
  const res = await ask(u.address, {
    method: 'PUT', signal, timeout: 180_000,
    // "308" means "go on" here. It has no address to go to, so nothing is ever followed.
    redirect: 'follow',
    body: piece ? (piece as Uint8Array<ArrayBuffer>) : null,
    headers: { 'Content-Type': u.type, 'Content-Range': piece ? `bytes ${u.sent}-${u.sent + piece.length - 1}/${total}` : `bytes */${total}` }
  })
  if (res.status === 308) {
    const arrived = /-(\d+)$/.exec(res.headers.get('range') ?? '')
    u.sent = arrived ? Math.min(total, Number(arrived[1]) + 1) : 0
    return null
  }
  if (res.ok) return (await res.json().catch(() => ({}))) as { id?: unknown }
  if (res.status === 404 || res.status === 410) {
    // YouTube has forgotten this upload; the next round starts a new one.
    u.address = ''
    u.sent = 0
    throw new YouTubeError('offline', '')
  }
  const err = await trouble(res)
  // After a cut line the network itself may send a piece twice. YouTube then objects to the second one.
  if (piece && err.problem !== 'offline' && [400, 409, 412, 416].includes(res.status)) throw Object.assign(err, { mixup: true })
  throw err
}

/** Runs until the video is there. A 'paused' error means the same upload can go on later. */
export async function send(u: Upload, { signal, onProgress, pause = 1000 }: Options): Promise<string> {
  const total = u.bytes.length
  let failed = 0
  // After any doubt, ask how much has arrived before sending more.
  let doubt = !!u.address
  let objected = -1
  let furthest = u.sent
  for (;;) {
    try {
      if (!u.address) await begin(u, signal)
      const before = u.sent
      const video = await put(u, doubt ? null : u.bytes.subarray(u.sent, u.sent + PIECE), signal)
      if (video) {
        if (typeof video.id !== 'string' || !/^[\w-]{6,20}$/.test(video.id)) throw new YouTubeError('failed', 'The video was sent, but YouTube didn’t confirm it. Look in YouTube Studio before you try again.')
        onProgress({ done: 1, waiting: false })
        return video.id
      }
      // A piece went up and nothing arrived: slow down like after any other failure.
      if (!doubt && u.sent <= before) throw new YouTubeError('offline', '')
      doubt = false
      // Hearing how much arrived isn't progress; more of it is.
      if (u.sent > furthest) failed = 0
      furthest = Math.max(furthest, u.sent)
      onProgress({ done: u.sent / total, waiting: false })
    } catch (err) {
      if (!(err instanceof YouTubeError)) throw err
      if ((err as { mixup?: boolean }).mixup && objected !== u.sent) {
        // Once per piece: when the count is right and YouTube still says no, it means it.
        objected = u.sent
        doubt = true
        continue
      }
      if (err.problem !== 'offline') throw err
      if (++failed >= TRIES) throw new YouTubeError('paused', 'The connection was lost, so the upload is waiting. Check your internet and continue. It goes on where it stopped.')
      onProgress({ done: u.sent / total, waiting: true })
      const { after = 0 } = err as { after?: number }
      await wait(Math.max(pause * 2 ** (failed - 1), Math.min(after, 60) * 1000), signal)
      doubt = !!u.address
    }
  }
}
