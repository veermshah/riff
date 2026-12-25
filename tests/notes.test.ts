import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { documentXmlText, isDateLine, readNoteFile, splitNotes } from '@shared/noteImport'
import { findQuote, newNote, normalizeNote, notePreview, noteTitle, notesBlock, quoteFrom, searchNotes } from '@shared/notes'

const para = (text: string, style = '') => `<w:p w:rsidR="00A1">${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
const docx = (body: string) => zipSync({
  '[Content_Types].xml': strToU8('<Types/>'),
  'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document><w:body>${body}</w:body></w:document>`)
})

describe('notes', () => {
  it('reads anything stored and refuses what is no note', () => {
    expect(normalizeNote(null)).toBeNull()
    expect(normalizeNote({ id: 'a' })).toBeNull()
    expect(normalizeNote({ id: 'a', text: 'hi', createdAt: 'x', source: 'fax', songs: ['s', 's', 3], memo: { duration: 1e9, bpm: 9000 } }))
      .toEqual({ id: 'a', text: 'hi', createdAt: 0, updatedAt: 0, songs: ['s'], memo: { duration: 300 } })
    const n = newNote('hello', 'typed', {}, 5)
    expect(normalizeNote(JSON.parse(JSON.stringify(n)))).toEqual(n)
  })
  it('titles a note by its first line', () => {
    expect(noteTitle({ text: '\n## **Kitchen** radio\nit was still on' })).toBe('Kitchen radio')
    expect(notePreview({ text: '\n## Kitchen radio\nit was still on\n\n- humming' })).toBe('it was still on / humming')
    expect(noteTitle({ text: '', memo: { duration: 3 } })).toBe('Voice memo')
  })
  it('finds notes by all the words typed, ignoring case and accents', () => {
    const notes = [newNote('Café at 6am, the kettle'), newNote('cafe closed')]
    expect(searchNotes(notes, 'KETTLE cafe')).toEqual([notes[0]])
    expect(searchNotes(notes, ' ')).toHaveLength(2)
  })
})

describe('quotes', () => {
  const text = 'The kettle’s been on since *six*.\nYour  jacket still hangs\nby the door, heartless'
  it('gives back the words as they were written', () => {
    expect(findQuote('"the kettle\'s been on since six"', text)).toBe('The kettle’s been on since six')
    expect(findQuote('your jacket still hangs by the door', text)).toBe('Your jacket still hangs by the door')
  })
  it('refuses what was changed, cut mid-word, or too short to mean anything', () => {
    expect(findQuote('your jacket hangs by the door', text)).toBeNull()
    expect(findQuote('the door, heart', text)).toBeNull()
    expect(findQuote('jacket', text)).toBeNull()
  })
  it('credits the note it is really in', () => {
    const notes = [{ id: 'a', text: 'nothing here' }, { id: 'b', text }]
    expect(quoteFrom('by the door', notes, 'a')).toEqual({ text: 'by the door', note: 'b' })
    const { idOf } = notesBlock(notes)
    expect([idOf('n2'), idOf('n3'), idOf(7), idOf('b')]).toEqual(['b', undefined, undefined, undefined])
  })
})

describe('reading files', () => {
  it('reads a Word document paragraph by paragraph', () => {
    const file = docx(para('Song ideas', 'Title') + para('Rain &amp; brake lights', 'Heading1') + para('Don&#8217;t call it &lt;') + '<w:p/>'
      + '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>one</w:t><w:br/><w:t>two</w:t></w:r><w:r><w:delText>gone</w:delText></w:r></w:p>')
    expect(readNoteFile('ideas.docx', file)).toBe('# Song ideas\n# Rain & brake lights\nDon’t call it <\n\n- one\ntwo')
  })
  it('counts a text box once', () => {
    expect(documentXmlText(`<mc:AlternateContent><mc:Choice>${para('box')}</mc:Choice><mc:Fallback>${para('box')}</mc:Fallback></mc:AlternateContent>`)).toBe('box')
  })
  it('reads text whatever program saved it', () => {
    expect(readNoteFile('a.txt', new Uint8Array([0xff, 0xfe, 0x68, 0, 0xe9, 0]))).toBe('hé')
    expect(readNoteFile('a.txt', new Uint8Array([0x63, 0x61, 0x66, 0xe9, 13, 10, 0x62]))).toBe('café\nb')
    expect(readNoteFile('a.md', strToU8('\ufeff# hi  \r\nthere\n\n'))).toBe('# hi\nthere')
  })
  it('says what to do with files it cannot read', () => {
    expect(() => readNoteFile('old.doc', new Uint8Array([0xd0, 0xcf]))).toThrow(/docx/)
    expect(() => readNoteFile('x.docx', strToU8('PKnonsense'))).toThrow(/damaged/)
    expect(() => readNoteFile('x.docx', zipSync({ 'a.txt': strToU8('a') }))).toThrow(/isn't a Word document/)
    expect(() => readNoteFile('x.txt', new Uint8Array([0, 1, 0, 2]))).toThrow(/text file/)
  })
})

describe('splitting a file into notes', () => {
  it('knows a date from a lyric that mentions one', () => {
    for (const d of ['2024-03-01', '3/4/24', 'March 3, 2024', 'Tuesday 12 Feb', '## 1st May 2023', '12 June 2022 - night bus', 'Aug 9 at 10:32 PM']) expect(isDateLine(d), d).toBe(true)
    for (const d of ['May 5 is when you left', 'march on', '1999 was better', 'June', 'I was born 3/4/99 in the rain']) expect(isDateLine(d), d).toBe(false)
  })
  it('splits a diary at its dates', () => {
    const r = splitNotes('2024-03-01\nbus at six\n\nstill raining\n\n2024-03-09\nyour jacket')
    expect(r).toEqual({ by: 'dates', pieces: ['2024-03-01\nbus at six\n\nstill raining', '2024-03-09\nyour jacket'] })
  })
  it('splits at the headings that repeat, not at the title of the file', () => {
    const r = splitNotes('# Ideas\n\n## Bus\none\n### deeper\ntwo\n## Door\nthree')
    expect(r.by).toBe('headings')
    expect(r.pieces).toEqual(['# Ideas', '## Bus\none\n### deeper\ntwo', '## Door\nthree'])
  })
  it('splits at drawn lines and drops the lines', () => {
    expect(splitNotes('one\n---\ntwo\n* * *\nthree')).toEqual({ by: 'lines', pieces: ['one', 'two', 'three'] })
  })
  it('splits a long list of thoughts at its gaps, keeping a title with its text', () => {
    const thought = (n: number) => `Thought ${n} goes on for a while, long enough to be worth a note of its own, about nothing much.\nand a second line.`
    const r = splitNotes([thought(1), 'Kitchen', thought(2), thought(3), thought(4), thought(5)].join('\n\n'))
    expect(r.by).toBe('gaps')
    expect(r.pieces).toHaveLength(5)
    expect(r.pieces[1]).toMatch(/^Kitchen\n\nThought 2/)
  })
  it('keeps short notes and lyrics whole', () => {
    expect(splitNotes('one\n\ntwo\n\nthree').by).toBeNull()
    const lyric = `[Verse 1]\n${'a line to sing\n'.repeat(12)}\n[Chorus]\n${'the hook again\n'.repeat(12)}\n\n[Verse 2]\n${'more\n'.repeat(60)}\n\n[Bridge]\nturn`
    expect(splitNotes(lyric)).toEqual({ by: null, pieces: [lyric] })
    expect(splitNotes('  \n ').pieces).toEqual([])
  })
  it('loses nothing', () => {
    const words = (s: string) => s.match(/\w+/g)!.join(' ')
    const text = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} ${'word '.repeat(90)}`).join('\n\n')
    const r = splitNotes(text)
    expect(r.pieces.length).toBeGreaterThan(5)
    expect(words(r.pieces.join('\n'))).toBe(words(text))
  })
})
