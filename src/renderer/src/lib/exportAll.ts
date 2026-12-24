import { strToU8, zip, type AsyncZippable } from 'fflate'
import { safeName } from '@shared/files'
import type { FileKind } from '@shared/ipc'
import { normalizeProject } from '@shared/project'
import { api } from './api'
import { store } from './db'
import type { AnyNote } from './collections'
import { listSongs } from './library'
import { packProject } from './projectFile'
import { listKept } from './syncStore'
import { encodeWav } from './wav'

// Everything on this computer in one file: project files that Riff opens again,
// and the notebook as plain text.

const ZIP: FileKind = { label: 'Zip', ext: ['zip'] }
/** More than this doesn't fit in one piece of memory. */
const LIMIT = 1800 * 1024 * 1024

/** Resolves to what to tell the person, or null when they changed their mind. */
export async function exportAll(): Promise<string | null> {
  const files: AsyncZippable = {}
  const names = new Set<string>()
  let size = 0
  const add = (folder: string, title: string, ext: string, bytes: Uint8Array) => {
    let name = `${folder}/${safeName(title)}.${ext}`
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${folder}/${safeName(title)} ${n}.${ext}`
    names.add(name.toLowerCase())
    size += bytes.length
    if (size > LIMIT) throw new Error('There are too many recordings for one file. Open each song and choose Export, Save project file instead.')
    // Project files are packed already.
    files[name] = [bytes, { level: ext === 'riff' || ext === 'wav' ? 0 : 6 }]
  }

  const songs = await listSongs()
  for (const { project } of songs) add('Songs', project.title, 'riff', await packProject(project))
  for (const k of (await listKept()) ?? []) if (k.project) add('Set aside', k.title, 'riff', await packProject(normalizeProject(k.project)))

  const notes = (await store<AnyNote>({ name: 'riff-library', version: 1, stores: ['songs', 'notes', 'meta'] }, 'notes').all()).filter((n) => typeof n?.text === 'string')
  if (notes.length) {
    const time = (n: AnyNote) => (typeof n.createdAt === 'number' ? n.createdAt : 0)
    notes.sort((a, b) => time(b) - time(a))
    add('Notebook', 'Notes', 'txt', strToU8(notes.map((n) => `${time(n) ? new Date(time(n)).toLocaleString() : ''}\n\n${n.text.trim()}\n`).join('\n----------\n\n')))
    add('Notebook', 'Notes', 'json', strToU8(JSON.stringify(notes, null, 2)))
    const memos = store<{ sampleRate: number; pcm: Int16Array }>({ name: 'riff-memos', version: 1, stores: ['audio'] }, 'audio')
    for (const n of notes) {
      const m = await memos.get(n.id)
      if (m?.pcm?.length) add('Notebook', n.text.trim().split('\n')[0].slice(0, 60) || 'Voice memo', 'wav', encodeWav([Float32Array.from(m.pcm, (v) => v / 32767)], m.sampleRate))
    }
  }
  if (!names.size) throw new Error('There is nothing to download yet.')

  const bytes = await new Promise<Uint8Array>((resolve, reject) => zip(files, (err, data) => (err ? reject(new Error('Packing everything into one file failed. Try again.')) : resolve(data))))
  const day = new Date().toLocaleDateString('en-CA')
  const path = await api.saveFile(bytes, `Riff ${day}`, ZIP)
  return path && `Saved ${songs.length} ${songs.length === 1 ? 'song' : 'songs'}${notes.length ? ` and ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}` : ''} to ${path}`
}
