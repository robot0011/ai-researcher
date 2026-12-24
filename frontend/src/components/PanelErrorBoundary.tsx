import { Component, type ReactNode } from 'react'

/** Keeps a failure in the side panel from taking the whole page and the chat with it. */
export class PanelErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="panel-empty" role="alert">
        <p>The PDF viewer could not be shown: {this.state.error.message}</p>
        <p>Reloading the page usually fixes this, but clears the chat.</p>
        <button type="button" className="pill pill-indigo" style={{ cursor: 'pointer' }} onClick={() => window.location.reload()}>
          Reload the page
        </button>
      </div>
    )
  }
}
