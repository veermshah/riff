import { useEffect, useRef } from 'react'
import type { ConnectorAsk, ToolAnswer } from '@shared/connectorCalls'
import { songSeconds, type Project } from '@shared/project'
import { api } from '../lib/api'
import { store } from '../lib/db'
import { clock } from '../lib/format'
import { listSongs } from '../lib/library'
import type { Edit } from './useProject'

interface Args {
  latest: React.RefObject<Project>
  edit: Edit
  /** Someone is singing: nothing may change under them. */
  recording: boolean
  /** The song is open in another window, which has the last word on it. */
  elsewhere: boolean
  flash: (msg: string) => void
}

const ok = (text: string): ToolAnswer => ({ ok: true, text })
const no = (text: string): ToolAnswer => ({ ok: false, text })
const day = (ms: number) => (ms > 0 ? new Date(ms).toISOString().slice(0, 10) : 'unknown')

async function songList(open: Project): Promise<string> {
  const songs = await listSongs()
  if (!songs.length) return `Only the open song, "${open.title}".`
  return songs.slice(0, 60).map(({ project: p, updatedAt }) =>
    `"${p.title}"${p.id === open.id ? ' (open now)' : ''}: ${clock(songSeconds(p))}, ${p.bpm} bpm, ${p.key}, last changed ${day(updatedAt)}`).join('\n')
}

const notebook = store<Record<string, unknown>>({ name: 'riff-library', version: 1, stores: ['songs', 'notes', 'meta'] }, 'notes')
const NOTE_LENGTH = 3000
const NOTES_LENGTH = 40_000

async function readNotes(search: unknown): Promise<string> {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const all = (await notebook.all())
    .map((n) => ({ title: text(n?.title), body: text(n?.text) || text(n?.body), at: typeof n?.updatedAt === 'number' ? n.updatedAt : 0 }))
    .filter((n) => n.title || n.body)
    .sort((a, b) => b.at - a.at)
  if (!all.length) return 'The notebook is empty. Ask the musician what the song should be about.'
  const wanted = text(search).toLowerCase()
  const found = all.filter((n) => `${n.title}\n${n.body}`.toLowerCase().includes(wanted))
  if (!found.length) return `None of the ${all.length} notes contains that. Leave "search" out to see the most recent ones.`
  const out: string[] = []
  let size = 0
  for (const n of found) {
    const entry = `## ${n.title || 'Untitled'} (${day(n.at)})\n${n.body.length > NOTE_LENGTH ? `${n.body.slice(0, NOTE_LENGTH)}… (cut short)` : n.body}`
    size += entry.length
    if (size > NOTES_LENGTH) break
    out.push(entry)
  }
  return `${out.length < found.length ? `The ${out.length} most recent of ${found.length} notes. Use "search" to find others.\n\n` : ''}${out.join('\n\n')}`
}

/** Lets the musician's own Claude app or Codex work on the open song. Each change is one step to undo, and is said out loud. */
export function useConnector({ latest, edit, recording, elsewhere, flash }: Args) {
  const now = useRef({ recording, elsewhere, flash })
  now.current = { recording, elsewhere, flash }

  useEffect(() => {
    const d = api.desktop
    if (!d) return

    const carryOut = async ({ tool, args, who }: ConnectorAsk): Promise<ToolAnswer> => {
      if (tool === 'list_songs') return ok(await songList(latest.current))
      if (tool === 'read_notes') return ok(await readNotes(args.search))
      const { runTool } = await import('@shared/connector/run')
      const by = who === 'Claude Code' ? 'Claude' : who
      const tried = runTool(latest.current, tool, args, by)
      if (!tried.project) return tried
      if (now.current.recording) return no('The musician is recording right now, so nothing can change under them. Nothing was written. Try again when they say they have finished.')
      if (now.current.elsewhere) return no('This song is open in another Riff window, which is the one to change. Nothing was written. Ask the musician to close the extra window, or to press "Use it here".')
      let out = tried
      edit((p) => {
        out = runTool(p, tool, args, by)
        return out.project ?? p
      })
      if (out.did) now.current.flash(`${who} ${out.did}. Undo takes it back.`)
      return out
    }

    // One at a time and in order, so each request sees what the one before it did.
    let queue = Promise.resolve()
    let known: string[] | null = null
    const off = [
      d.on('connector:ask', (ask) => {
        queue = queue.then(async () => {
          const { ok, text } = await carryOut(ask).catch((err: unknown) => {
            console.error(err)
            return no('Something went wrong in Riff. Try again.')
          })
          await d.call('connector:answer', ask.id, { ok, text })
        })
      }),
      d.on('connector:status', ({ clients }) => {
        const fresh = clients.filter((c) => known && !known.includes(c))
        known = clients
        if (fresh.length) now.current.flash(`${fresh.join(' and ')} is connected to Riff.`)
      })
    ]
    void d.call('connector:status').then((s) => { known ??= s.clients })
    return () => off.forEach((f) => f())
  }, [edit, latest])
}
