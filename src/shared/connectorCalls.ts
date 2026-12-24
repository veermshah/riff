// The Riff connector: the musician's own Claude app, Claude Code or Codex
// working on the song that is open. Desktop only, and off until it's turned on.

export interface ConnectorStatus {
  on: boolean
  /** Who is connected right now, by name. */
  clients: string[]
  /** Why it isn't working, in plain words, or ''. */
  problem: string
  /** What to type in a terminal to add Riff there. */
  commands: { claude: string; codex: string }
}

/** One request from a connected assistant, for the page to carry out on the open song. */
export interface ConnectorAsk {
  id: string
  tool: string
  args: Record<string, unknown>
  /** "Claude", "Codex"… */
  who: string
}

export interface ToolAnswer {
  ok: boolean
  text: string
}

declare module './desktop' {
  interface DesktopCalls {
    'connector:status'(): ConnectorStatus
    'connector:switch'(on: boolean): ConnectorStatus
    /** Hands Riff's extension to the Claude app, which asks before installing it. */
    'connector:install'(): { ok: boolean; message: string }
    /** Resolves to where it was saved, or null when the musician changed their mind. */
    'connector:save'(): string | null
    'connector:copy'(which: 'claude' | 'codex'): void
    'connector:answer'(id: string, answer: ToolAnswer): void
  }
  interface DesktopEvents {
    'connector:status': ConnectorStatus
    'connector:ask': ConnectorAsk
  }
}
