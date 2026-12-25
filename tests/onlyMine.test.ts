import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { onlyMine } from './helpers/onlyMine'

const dir = mkdtempSync(join(tmpdir(), 'riff-test-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('can tell a private file from one other people can read', () => {
  const file = join(dir, 'secret')
  writeFileSync(file, 'x', { mode: 0o600 })
  expect(onlyMine(file)).toBe(true)
  // S-1-1-0 is Everyone, whatever language Windows is in.
  if (process.platform === 'win32') execFileSync('icacls', [file, '/grant', '*S-1-1-0:R'], { stdio: 'pipe' })
  else chmodSync(file, 0o644)
  expect(onlyMine(file)).toBe(false)
})
