import type { PickedFile } from './ipc'

// What the desktop window itself does: files opened from the system, the
// application menu, and news of a new version.

/** Menu choices the page carries out, because only it knows the song. */
export type MenuPick = 'save' | 'undo' | 'redo'

export interface NewVersion {
  version: string
  current: string
  /** It is on this computer, checked, and goes in when Riff closes. */
  ready: boolean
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
    /** Close Riff, put the new version in and open it again. */
    'version:restart'(): void
  }
  interface DesktopEvents {
    /** There is something to fetch with `files:next`. */
    'files:waiting': null
    'menu:pick': MenuPick
    'version:found': NewVersion
  }
}
