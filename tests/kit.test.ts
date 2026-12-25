import { describe, expect, it } from 'vitest'
import { emptyProject, type Project } from '../src/shared/project'
import { normalizeRelease, type People, type ReleaseInfo } from '../src/shared/release'
import { kitFiles, kitSheet, kitSteps, toolLinks } from '../src/shared/kit'

const NOW = '2026-12-24'
const people: People = { writers: [{ name: 'Ann Marie Lee', words: true, music: true }, { name: 'Bo Berg', words: false, music: true }], producers: [], owner: 'Ann Marie Lee' }
const song = (r: Partial<ReleaseInfo> = {}): Project => ({
  ...emptyProject(), title: 'Late Night',
  release: { ...normalizeRelease(null), artist: 'Ann Lee', guests: ['Cy'], genre: 'Pop', language: 'en', explicit: false, date: '2027-02-12', ai: { music: true, vocals: false, lyrics: false, tools: 'ACE-Step 1.5, Claude' }, ...r }
})
const value = (p: Project, label: string) => kitSteps(p, people, NOW).flatMap((s) => s.fields).find((f) => f.label === label)?.value

describe('the kit for a distributor', () => {
  it('follows each one’s own rules', () => {
    const [rn, so] = [song(), song({ distributor: 'soundon' })]
    expect([value(rn, 'Release title'), value(so, 'Title'), value(so, 'Featured artist')]).toEqual(['Late Night (feat. Cy)', 'Late Night', 'Cy'])
    expect([kitFiles(rn)[0], kitFiles(so)[0]]).toEqual(['Ann Lee - Late Night.flac', 'Ann Lee - Late Night.wav'])
    expect([value(rn, 'Composers'), value(rn, 'Lyricist'), value(rn, 'Composition copyright (C line)')]).toEqual(['Ann Marie Lee, Bo Berg', 'Ann Marie Lee', 'Ann Marie Lee'])
    expect(value(so, '© line')).toBe('2026 Ann Marie Lee')
  })

  it('never puts an AI tool in a form field, and keeps the truth next to it', () => {
    for (const p of [song(), song({ distributor: 'soundon' })]) {
      expect(JSON.stringify(kitSteps(p, people, NOW).map((s) => s.fields))).not.toMatch(/ACE-Step|Claude/)
      expect(kitSheet(p, people, NOW)).toMatch(/answer truthfully\r\n.*made with AI tools.*ACE-Step/)
    }
    expect(toolLinks('ACE-Step 1.5, Claude')).toHaveLength(2)
  })

  it('leaves out stores that don’t take AI music, only when there is some', () => {
    const stores = (p: Project) => kitSteps(p, people, NOW).find((s) => s.id === 'stores')!.text
    expect(stores(song())).toContain('Amazon')
    expect(stores(song({ ai: { music: false, vocals: false, lyrics: false, tools: '' } }))).not.toContain('Amazon')
  })

  it('has file names every computer takes', () => {
    expect(kitFiles({ ...song({ artist: 'A/C: "D"' }), title: 'Why? <3' })[0]).toBe('AC D - Why 3.flac')
  })
})
