// Putting a song's video on the person's own YouTube channel, desktop only.
// The main process signs in and uploads; the page never sees a token.

export const TITLE_MAX = 100
export const TEXT_MAX = 5000
/** All tags together, counted the way YouTube does: a tag with a space counts its quotes too. */
export const TAGS_MAX = 500

export interface VideoDetails {
  title: string
  description: string
  tags: string[]
  /** AI made the music, or something else YouTube wants to hear about. */
  madeWithAi: boolean
  /** Asked by law: is this a video for children? */
  forKids: boolean
}

export interface Channel {
  id: string
  name: string
  /** Null when the channel hides it. */
  subscribers: number | null
  views: number
  videos: number
}

export interface VideoStats {
  id: string
  title: string
  privacy: 'private' | 'unlisted' | 'public'
  views: number
  likes: number
  comments: number
}

/** What went wrong, for a page that offers a way out. */
export type YouTubeProblem =
  | 'setup' | 'signed-out' | 'expired' | 'cancelled' | 'offline' | 'quota' | 'limit' | 'no-channel' | 'not-enabled' | 'refused' | 'paused' | 'busy' | 'failed'

export type YouTubeResult<T> = ({ ok: true } & T) | { ok: false; problem: YouTubeProblem; error: string }

export interface YouTubeStatus {
  /** The person's own Google client is filled in. */
  client: boolean
  connected: boolean
  /** An upload that stopped halfway and can go on. */
  paused: { title: string; done: number } | null
}

declare module './desktop' {
  interface DesktopCalls {
    'youtube:status'(): YouTubeStatus
    /** The contents of Google's file, or an id and a secret. Checked and kept in the main process. */
    'youtube:client'(client: { id: string; secret: string } | { file: string }): YouTubeResult<object>
    /** Opens the browser and waits for the person. */
    'youtube:connect'(): YouTubeResult<{ channel: Channel }>
    'youtube:cancelConnect'(): void
    /** `all` also forgets the Google client. */
    'youtube:disconnect'(all?: boolean): { confirmed: boolean }
    'youtube:stats'(ids: string[]): YouTubeResult<{ channel: Channel; videos: VideoStats[] }>
    /** Always private. There is no way to ask for anything else. */
    'youtube:upload'(video: { bytes: Uint8Array; type: 'video/webm' | 'video/mp4'; details: VideoDetails }): YouTubeResult<{ id: string }>
    /** Go on with an upload that stopped halfway. */
    'youtube:resume'(): YouTubeResult<{ id: string }>
    'youtube:cancelUpload'(): void
  }
  interface DesktopEvents {
    /** `waiting` while the connection is gone and Riff tries again by itself. */
    'youtube:progress': { done: number; waiting: boolean }
  }
}

const CLIENT_ID = /^[\w.-]{5,200}\.apps\.googleusercontent\.com$/
const SECRET = /^[\x21-\x7e]{10,200}$/

/** Read what Google hands out: the downloaded file, or the two values by themselves. Null when it isn't one for a desktop app. */
export function readClient(raw: unknown): { id: string; secret: string } | { wrong: string } {
  let r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (typeof r.file === 'string') {
    try {
      const file = JSON.parse(r.file.slice(0, 20_000)) as Record<string, unknown> | null
      if (file?.web) return { wrong: 'This client is for a website. Make one with the type “Desktop app”.' }
      const inner = file?.installed
      if (!inner || typeof inner !== 'object') return { wrong: 'This isn’t the file Google gives you for a client. Its name starts with “client_secret”.' }
      const { client_id, client_secret } = inner as Record<string, unknown>
      r = { id: client_id, secret: client_secret }
    } catch {
      return { wrong: 'This isn’t the file Google gives you for a client. Its name starts with “client_secret”.' }
    }
  }
  const [id, secret] = [r.id, r.secret].map((v) => (typeof v === 'string' ? v.trim() : ''))
  if (!CLIENT_ID.test(id)) return { wrong: 'The client ID isn’t complete. It ends in .apps.googleusercontent.com.' }
  if (!SECRET.test(secret)) return { wrong: 'The client secret isn’t complete. Copy it again from Google.' }
  return { id, secret }
}

/** YouTube refuses these two characters in titles and descriptions. */
const plain = (s: string) => s.replace(/</g, '‹').replace(/>/g, '›')
/** Cut to length without splitting a character in two. */
const cut = (s: string, max: number) => (s.length <= max ? s : [...s].reduce((t, c) => (t.length + c.length <= max ? t + c : t), ''))

const tagLength = (t: string) => t.length + (/\s/.test(t) ? 2 : 0)

/** Tags that fit, without doubles. */
export function fitTags(tags: string[]): string[] {
  const out: string[] = []
  let used = 0
  for (const raw of tags) {
    const t = cut(plain(raw).replace(/[,"]/g, ' ').replace(/\s+/g, ' ').trim(), 100)
    if (!t || out.some((x) => x.toLowerCase() === t.toLowerCase())) continue
    const more = tagLength(t) + (out.length ? 1 : 0)
    if (used + more > TAGS_MAX) break
    out.push(t)
    used += more
  }
  return out
}

/** A first version of what people read under the video. Legal names are never in it. */
export function suggestVideo(title: string, artist: string, guests: string[], genre: string, lyrics: string, made: string): { title: string; text: string; tags: string } {
  const by = [artist, ...guests].map((n) => n.trim()).filter(Boolean)
  const words = lyrics.trim() ? `Lyrics\n\n${lyrics.trim()}` : ''
  return {
    title: cut(by.length ? `${by[0]} - ${title}${by.length > 1 ? ` (feat. ${by.slice(1).join(', ')})` : ''}` : title, TITLE_MAX),
    text: cut([by.length ? `“${title}” by ${by.join(' and ')}.` : `“${title}”`, made, words].filter(Boolean).join('\n\n'), TEXT_MAX),
    tags: fitTags([title, ...by, genre, 'original song']).join(', ')
  }
}

/** What is sent to YouTube. Private is written here, once, and nothing the page sends can change it. */
export function videoResource(raw: unknown) {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const title = cut(plain(text(d.title)).replace(/\s+/g, ' ').trim(), TITLE_MAX)
  return {
    snippet: {
      title: title || 'Untitled',
      description: cut(plain(text(d.description)), TEXT_MAX),
      tags: fitTags(Array.isArray(d.tags) ? d.tags.filter((t): t is string => typeof t === 'string').slice(0, 100) : []),
      categoryId: '10'
    },
    status: { privacyStatus: 'private' as const, selfDeclaredMadeForKids: d.forKids === true, containsSyntheticMedia: d.madeWithAi === true }
  }
}

const count = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : 0
}
type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const items = (body: unknown): Json[] => (Array.isArray(obj(body).items) ? (obj(body).items as unknown[]).map(obj) : [])
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '')

export function readChannel(body: unknown): Channel | null {
  const c = items(body)[0]
  if (!c) return null
  const s = obj(c.statistics)
  return { id: str(c.id), name: str(obj(c.snippet).title) || 'Your channel', subscribers: s.hiddenSubscriberCount === true ? null : count(s.subscriberCount), views: count(s.viewCount), videos: count(s.videoCount) }
}

export function readVideos(body: unknown): VideoStats[] {
  return items(body).map((v) => {
    const s = obj(v.statistics)
    const privacy = obj(v.status).privacyStatus
    return { id: str(v.id), title: str(obj(v.snippet).title), privacy: privacy === 'public' || privacy === 'unlisted' ? privacy : 'private', views: count(s.viewCount), likes: count(s.likeCount), comments: count(s.commentCount) }
  })
}

const SAYS: Partial<Record<string, [YouTubeProblem, string]>> = {
  quotaExceeded: ['quota', 'Your Google project has used up what it may do on YouTube today. It starts again at midnight in California.'],
  dailyLimitExceeded: ['quota', 'Your Google project has used up what it may do on YouTube today. It starts again at midnight in California.'],
  rateLimitExceeded: ['busy', 'That was a lot at once for YouTube. Wait a minute and try again.'],
  userRateLimitExceeded: ['busy', 'That was a lot at once for YouTube. Wait a minute and try again.'],
  uploadLimitExceeded: ['limit', 'Your channel has reached the number of videos it may upload in a day. Try again tomorrow. Verifying your phone number on YouTube raises the limit.'],
  youtubeSignupRequired: ['no-channel', 'This Google account has no YouTube channel yet. Open YouTube, choose “Create a channel”, then try again.'],
  channelNotFound: ['no-channel', 'This Google account has no YouTube channel yet. Open YouTube, choose “Create a channel”, then try again.'],
  accessNotConfigured: ['not-enabled', 'The YouTube Data API is still switched off in your Google project. Open it with the link below, press “Enable”, wait a minute and try again.'],
  SERVICE_DISABLED: ['not-enabled', 'The YouTube Data API is still switched off in your Google project. Open it with the link below, press “Enable”, wait a minute and try again.'],
  insufficientPermissions: ['expired', 'Riff may not do this on your channel. Connect again and leave both boxes ticked.'],
  authError: ['expired', 'YouTube ended the connection. Connect again.'],
  invalidTitle: ['refused', 'YouTube didn’t accept the title. Change it and try again.'],
  invalidDescription: ['refused', 'YouTube didn’t accept the description. Change it and try again.'],
  invalidTags: ['refused', 'YouTube didn’t accept the tags. Remove a few and try again.'],
  uploadTooLarge: ['refused', 'The video is too large for YouTube.'],
  forbidden: ['refused', 'YouTube didn’t allow this. Look in YouTube Studio whether your channel has a warning or a limit.']
}

/** An answer from YouTube that wasn't a yes, in words the person can use. */
export function explainYouTube(status: number, body: unknown): { problem: YouTubeProblem; error: string } {
  const e = obj(obj(body).error)
  const reasons = [...(Array.isArray(e.details) ? e.details : []), ...(Array.isArray(e.errors) ? e.errors : [])].map((x) => str(obj(x).reason))
  for (const r of reasons) {
    const known = SAYS[r]
    if (known) return { problem: known[0], error: known[1] }
  }
  if (status === 401) return { problem: 'expired', error: 'YouTube ended the connection. Connect again.' }
  if (status >= 500) return { problem: 'busy', error: 'YouTube has a problem at the moment. Try again in a few minutes.' }
  const reason = reasons[0]?.replace(/[^\w-]/g, '')
  return { problem: 'failed', error: `YouTube said no${reason ? ` (${reason})` : ''}. Try again, or look in YouTube Studio.` }
}
