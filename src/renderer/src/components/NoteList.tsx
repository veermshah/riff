import { useEffect, useMemo, useRef, useState } from 'react'
import { NOTE_FILES, readNoteFile, splitNotes, type Split } from '@shared/noteImport'
import { MAX_MEMO_SECONDS, newNote, notePreview, noteTitle, searchNotes, type IdeaNote } from '@shared/notes'
import { useStudio } from '../hooks/studio'
import { audioSeconds, fromBuffer } from '../lib/audio'
import { ago, clock } from '../lib/format'
import { hasAccounts } from '../lib/account'
import { deleteNotes, holdNote, putMemo, saveNote, saveNotes } from '../lib/notebook'
import { CloseIcon, MicIcon } from './Icons'
import { MemoNote } from './MemoNote'
import { MemoTape } from './MemoTape'

interface Props {
  notes: IdeaNote[] | null
  picked: string[]
  onPick: (ids: string[]) => void
}

/** What became of one imported file. */
interface Arrival {
  name: string
  error?: string
  notes: IdeaNote[]
  split?: Split
}

const AUDIO = ['wav', 'mp3', 'm4a', 'aac', 'ogg', 'webm', 'flac']
const SPLIT_AT: Record<NonNullable<Split['by']>, string> = {
  dates: 'split at its dates', headings: 'split at its headings', lines: 'split at its lines', gaps: 'split at its gaps', size: 'in readable pieces'
}
const some = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const extOf = (name: string) => name.split('.').pop()!.toLowerCase()

async function readAudio(file: File): Promise<IdeaNote> {
  const decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await file.arrayBuffer()).catch(() => {
    throw new Error(`Riff can't play “${file.name}”. Try WAV, MP3 or M4A.`)
  })
  const audio = fromBuffer(decoded)
  if (audioSeconds(audio) > MAX_MEMO_SECONDS) throw new Error(`“${file.name}” is longer than ${MAX_MEMO_SECONDS / 60} minutes, too long for a memo. Import it on the Record tab.`)
  const note = newNote(file.name.replace(/\.\w+$/, ''), 'voice', { from: file.name, memo: { duration: audioSeconds(audio) } })
  if (!(await putMemo(note.id, audio))) throw new Error(`There is no room to store “${file.name}” on this computer.`)
  return note
}

async function readFile(file: File, now: number): Promise<Arrival> {
  try {
    if (file.type.startsWith('audio/') || AUDIO.includes(extOf(file.name))) return { name: file.name, notes: [await readAudio(file)] }
    if (file.size > 20e6) throw new Error(`“${file.name}” is too big to be notes.`)
    const split = splitNotes(readNoteFile(file.name, new Uint8Array(await file.arrayBuffer())))
    if (!split.pieces.length) throw new Error(`“${file.name}” has no words in it.`)
    return { name: file.name, split, notes: inOrder(split.pieces, { from: file.name }, now) }
  } catch (err) {
    return { name: file.name, notes: [], error: err instanceof Error ? err.message : String(err) }
  }
}

/** Notes of one file, stamped so that newest first shows them in the order they were written. */
const inOrder = (pieces: string[], extra: Partial<IdeaNote> = {}, now = Date.now()) =>
  pieces.map((p, i) => newNote(p, extra.from ? 'file' : 'typed', extra, now - i))

/** Everything in the notebook: write, import, record, look for and pick notes. */
export function NoteList({ notes, picked, onPick }: Props) {
  const { flash, recorder } = useStudio()
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [arrivals, setArrivals] = useState<Arrival[]>([])
  const [reading, setReading] = useState(false)
  const [taping, setTaping] = useState(false)
  const [over, setOver] = useState(false)
  const chooser = useRef<HTMLInputElement>(null)

  const found = useMemo(() => searchNotes(notes ?? [], query), [notes, query])
  const pasted = useMemo(() => (text.length > 300 ? splitNotes(text.replace(/\r\n?/g, '\n')) : null), [text])

  const keep = async (list: IdeaNote[]) => {
    const ok = await saveNotes(list)
    if (!ok) flash('This browser is not letting Riff store anything, so your note is gone once you close the page.')
    return ok
  }

  const add = async (pieces: string[]) => {
    const list = inOrder(pieces)
    // The text only leaves the box once it is safe.
    if (await keep(list)) setText('')
  }

  const bring = async (files: File[]) => {
    if (!files.length) return
    setReading(true)
    const all: Arrival[] = []
    let now = Date.now()
    for (const f of files) {
      all.push(await readFile(f, now))
      now -= all.at(-1)!.notes.length
    }
    const list = all.flatMap((a) => a.notes)
    if (list.length) await keep(list)
    setArrivals(all)
    setReading(false)
  }

  // Files can be dropped anywhere on the page while the notebook is open. Missing it would make a browser leave Riff.
  const latest = useRef(bring)
  latest.current = bring
  useEffect(() => {
    let depth = 0
    const files = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const on: [keyof WindowEventMap, (e: DragEvent) => void][] = [
      ['dragenter', (e) => { if (files(e) && !depth++) setOver(true) }],
      ['dragleave', (e) => { if (files(e) && --depth <= 0) { depth = 0; setOver(false) } }],
      ['dragover', (e) => { if (files(e)) e.preventDefault() }],
      ['drop', (e) => {
        if (!files(e)) return
        e.preventDefault()
        depth = 0
        setOver(false)
        void latest.current([...e.dataTransfer!.files])
      }]
    ]
    for (const [name, fn] of on) window.addEventListener(name, fn as EventListener)
    return () => { for (const [name, fn] of on) window.removeEventListener(name, fn as EventListener) }
  }, [])

  /** Put a file that was split back together, or take it out again. */
  const redo = async (a: Arrival, whole: boolean) => {
    const gone = a.notes.map((n) => n.id)
    const list = whole ? [newNote(a.split!.pieces.join('\n\n'), 'file', { from: a.name })] : []
    if (list.length && !(await keep(list))) return
    await deleteNotes(gone)
    onPick(picked.filter((id) => !gone.includes(id)))
    setArrivals((all) => (whole ? all.map((x) => (x === a ? { ...a, split: { pieces: a.split!.pieces, by: null }, notes: list } : x)) : all.filter((x) => x !== a)))
  }

  const toggle = (id: string) => onPick(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])

  return (
    <section className={`nb-notes${over ? ' over' : ''}`} aria-label="Your notes">
      <form className="nb-new" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void add([text.trim()]) }}>
        <textarea
          className="nb-ruled"
          rows={3}
          value={text}
          aria-label="New note"
          placeholder="Write or paste a thought, a line, something somebody said"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit() }}
        />
        <div className="nb-row">
          <button type="submit" className={text.trim() ? 'primary' : ''} disabled={!text.trim()}>{pasted?.by ? 'Add as one note' : 'Add note'}</button>
          {pasted?.by && <button type="button" onClick={() => void add(pasted.pieces)}>Add as {pasted.pieces.length} notes</button>}
          <span className="spacer" />
          <button type="button" disabled={reading} onClick={() => chooser.current?.click()} title="Text, Markdown, Word documents and voice memos">{reading ? 'Reading…' : 'Import files'}</button>
          <button type="button" disabled={taping || recorder.busy} onClick={() => setTaping(true)}><MicIcon /> Voice memo</button>
          <input
            ref={chooser}
            type="file"
            multiple
            hidden
            accept={[...NOTE_FILES, ...AUDIO].map((x) => `.${x}`).join(',')}
            onChange={(e) => {
              void bring([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
        </div>
      </form>

      {taping && <MemoTape onClose={() => setTaping(false)} onKept={(n) => { setTaping(false); setOpen(n.id) }} />}

      {arrivals.length > 0 && (
        <div className="nb-arrivals" role="status">
          <button className="link nb-dismiss" onClick={() => setArrivals([])} aria-label="Dismiss"><CloseIcon /></button>
          {arrivals.map((a) => (
            <p key={a.name} className={a.error ? 'error-text' : ''}>
              {a.error ?? <><b>{a.name}</b>: {some(a.notes.length, 'note')}{a.split?.by ? `, ${SPLIT_AT[a.split.by]}` : ''}.</>}
              {!!a.split?.by && <button className="link" onClick={() => void redo(a, true)}>Keep it as one note</button>}
              {a.notes.length > 0 && <button className="link" onClick={() => void redo(a, false)}>Take it out again</button>}
            </p>
          ))}
        </div>
      )}

      {(notes?.length ?? 0) > 5 && (
        <div className="nb-find">
          <input type="search" value={query} aria-label="Search your notes" placeholder="Search your notes" onChange={(e) => setQuery(e.target.value)} />
          <span className="muted">{query.trim() ? `${found.length} of ${notes!.length}` : some(notes!.length, 'note')}</span>
        </div>
      )}

      <ul className="nb-list">
        {found.map((n) => (
          <NoteRow key={n.id} note={n} picked={picked.includes(n.id)} open={open === n.id} onToggle={() => toggle(n.id)} onOpen={(v) => setOpen(v ? n.id : null)} />
        ))}
      </ul>
      {picked.length > 0 && (
        <div className="nb-jump">
          <button className="primary" onClick={(e) => e.currentTarget.closest('.nb-pages')?.querySelector('.nb-plan')?.scrollIntoView({ behavior: 'smooth' })}>{picked.length} picked, go to the plan</button>
        </div>
      )}
      {notes?.length === 0 && !taping && (
        <div className="nb-none">
          <p>Nothing in here yet. Write something above, or drop files anywhere on this page: text, Markdown, Word documents, voice memos.</p>
          <p className="muted">Notes belong to you, not to one song, so they are here whichever song is open. They stay on this computer{hasAccounts && ', unless you sign in to a Riff account to have them on your other computers too'}. Only the ones you pick are sent to the AI, and only when you ask for a plan, lyrics or music.</p>
        </div>
      )}
      {!!notes?.length && !found.length && <p className="muted">No note has all of those words in it.</p>}
    </section>
  )
}

function NoteRow({ note, picked, open, onToggle, onOpen }: { note: IdeaNote; picked: boolean; open: boolean; onToggle: () => void; onOpen: (open: boolean) => void }) {
  const { project, flash } = useStudio()
  const [text, setText] = useState(note.text)
  const [sure, setSure] = useState(false)
  useEffect(() => setText(note.text), [note.text])

  const gone = useRef(false)
  const save = async (value = text) => {
    if (value === note.text || gone.current) return
    if (!(await saveNote({ ...note, text: value, updatedAt: Date.now() }))) flash('That change could not be stored on this computer.')
  }
  // Closing the page or the row must not lose what was typed.
  const latest = useRef(save)
  latest.current = save
  useEffect(() => {
    if (!open || text === note.text) return
    const id = window.setTimeout(() => void latest.current(), 600)
    return () => window.clearTimeout(id)
  }, [open, text, note.text])
  useEffect(() => () => void latest.current(), [])
  // A change from another computer waits until you're done with this one.
  useEffect(() => (open ? holdNote(note.id) : undefined), [open, note.id])

  const title = noteTitle(note)
  const preview = notePreview(note)
  return (
    <li className={`nb-note${picked ? ' picked' : ''}${open ? ' open' : ''}`}>
      <input type="checkbox" checked={picked} onChange={onToggle} aria-label={`Use “${title}” for this song`} title="Use it for this song" />
      <div className="nb-note-body">
        <button className="nb-note-head" aria-expanded={open} onClick={() => { void save(); onOpen(!open) }}>
          <span className="nb-title">{title}</span>
          {!open && preview && <span className="nb-preview">{preview}</span>}
          <span className="nb-meta">
            {ago(note.createdAt)}
            {note.memo && `, memo ${clock(note.memo.duration)}`}
            {note.from && !note.memo && `, from ${note.from}`}
            {note.songs?.includes(project.id) && ', in this song'}
          </span>
        </button>
        {open && (
          <>
            {note.memo && <MemoNote note={note} />}
            <textarea
              className="nb-ruled"
              value={text}
              rows={Math.min(16, Math.max(3, text.split('\n').length + 1))}
              aria-label="Note text"
              placeholder={note.memo ? 'What is this one? Words you write here can go into a plan.' : ''}
              onChange={(e) => setText(e.target.value)}
              onBlur={() => void save()}
            />
            <div className="nb-row">
              <button onClick={() => { void save(); onOpen(false) }}>Done</button>
              <span className="spacer" />
              {sure
                ? <><button className="danger" onClick={() => { gone.current = true; void deleteNotes([note.id]) }}>Delete for good</button><button onClick={() => setSure(false)}>Keep</button></>
                : <button className="link" onClick={() => setSure(true)}>Delete</button>}
            </div>
          </>
        )}
      </div>
    </li>
  )
}
