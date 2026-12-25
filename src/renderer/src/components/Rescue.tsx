import { Component, type ReactNode } from 'react'
import { startBlankNext } from '../lib/library'

/** Shown in place of an empty window when something in Riff breaks. */
export class Rescue extends Component<{ children: ReactNode }, { broke: string | null }> {
  state = { broke: null as string | null }

  static getDerivedStateFromError(err: unknown) {
    return { broke: err instanceof Error ? err.message || err.name : String(err) }
  }

  render() {
    if (this.state.broke === null) return this.props.children
    return (
      <main className="rescue" role="alert">
        <h1>Riff hit a snag.</h1>
        <p>Your songs are still in the library. Open this one again to carry on. If it breaks again, start with a blank song and tell us what you were doing.</p>
        <div>
          <button className="primary" autoFocus onClick={() => location.reload()}>Open my song again</button>
          <button onClick={() => { startBlankNext(); location.reload() }}>Start with a blank song</button>
        </div>
        <small>What went wrong: {this.state.broke}</small>
      </main>
    )
  }
}
