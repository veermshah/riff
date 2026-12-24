import type { PickedFile } from './ipc'

// What the desktop window itself does: files opened from the system, the
// application menu, and news of a new version.

/** Menu choices the page carries out, because only it knows the song. */
export type MenuPick = 'save' | 'undo' | 'redo'

export interface NewVersion {
  version: string
  current: string
}

declare module './desktop' {
  interface DesktopCalls {
    /** The next project file the system asked Riff to open. */
    'files:next'(): PickedFile | { error: string } | null
    /** A newer version, unless the musician has already said "not now" to it. */
    'version:new'(): NewVersion | null
    /** Open its download page in the browser. */
    'version:get'(): void
    'version:skip'(): void
  }
  interface DesktopEvents {
    /** There is something to fetch with `files:next`. */
    'files:waiting': null
    'menu:pick': MenuPick
    'version:found': NewVersion
  }
}
