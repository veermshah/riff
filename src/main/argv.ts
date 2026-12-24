import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The project files named on a command line. Linux file managers pass file:// addresses. */
export function projectPaths(argv: string[], cwd: string): string[] {
  return argv
    .filter((a) => !a.startsWith('-') && /\.riff(\.json)?$/i.test(a))
    .flatMap((a) => {
      try {
        return [a.startsWith('file:') ? fileURLToPath(a) : resolve(cwd, a)]
      } catch {
        return []
      }
    })
}
