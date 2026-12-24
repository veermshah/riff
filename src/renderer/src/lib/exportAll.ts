import { strToU8, zip, type AsyncZippable } from 'fflate'
import { safeName } from '@shared/files'
import type { FileKind } from '@shared/ipc'
import { noteTitle } from '@shared/notes'
import { normalizeProject } from '@shared/project'
import type { People } from '@shared/release'
import { api } from './api'
import { listSongs } from './library'
import { getMemo, listNotes } from './notebook'
import { packProject } from './projectFile'
import { covers, loadPeople } from './releaseStore'
import { listKept } from './syncStore'
import { encodeWav } from './wav'

// Everything on this computer in one file: project files that Riff opens again,
// the notebook as plain text, and what belongs to a release. That includes legal
// names, which nothing else takes off this computer; the button says so.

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

  for (const { project } of songs) {
    const cover = await covers.get(project.id)
    if (cover) add('Release', `${project.title} cover`, 'jpg', new Uint8Array(await cover.file.arrayBuffer()))
    const names = namesText(await loadPeople(project.id))
    if (names) add('Release', `${project.title} legal names`, 'txt', strToU8(names))
  }

  const notes = await listNotes()
  if (notes.length) {
    add('Notebook', 'Notes', 'txt', strToU8(notes.map((n) => `${n.createdAt ? new Date(n.createdAt).toLocaleString() : ''}\n\n${n.text.trim()}\n`).join('\n----------\n\n')))
    add('Notebook', 'Notes', 'json', strToU8(JSON.stringify(notes, null, 2)))
    for (const n of notes) {
      const memo = n.memo && (await getMemo(n.id))
      if (memo) add('Notebook', noteTitle(n), 'wav', encodeWav(memo.channels, memo.sampleRate))
    }
  }
  if (!names.size) throw new Error('There is nothing to download yet.')

  const bytes = await new Promise<Uint8Array>((resolve, reject) => zip(files, (err, data) => (err ? reject(new Error('Packing everything into one file failed. Try again.')) : resolve(data))))
  const day = new Date().toLocaleDateString('en-CA')
  const path = await api.saveFile(bytes, `Riff ${day}`, ZIP)
  return path && `Saved ${songs.length} ${songs.length === 1 ? 'song' : 'songs'}${notes.length ? ` and ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}` : ''} to ${path}`
}

function namesText({ writers, producers, owner }: People): string {
  const did = (w: People['writers'][number]) => [w.words && 'words', w.music && 'music'].filter(Boolean).join(' and ')
  return [
    ...writers.filter((w) => w.name.trim()).map((w) => `Writer: ${w.name}${did(w) && ` (${did(w)})`}`),
    ...producers.filter((p) => p.trim()).map((p) => `Producer: ${p}`),
    ...(owner.trim() ? [`Owner: ${owner}`] : [])
  ].join('\n')
}
