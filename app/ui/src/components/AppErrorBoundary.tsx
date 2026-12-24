// The last catch for an error while drawing. Without it React removes the whole app, and
// the page is blank.
import { Component, type ReactNode } from 'react'
import { isReloading } from '../lib/staleBuild'

export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    if (isReloading()) return <div className="flex items-center justify-center h-full text-ui-md" style={{ color: 'var(--sol-text)' }}>Loading the new version…</div>
    return (
      <div role="alert" className="flex flex-col items-center justify-center gap-3 h-full p-6 text-center text-ui-md" style={{ color: 'var(--sol-text-dark)' }}>
        <p className="font-semibold">The app stopped because of an error.</p>
        <p className="select-text" style={{ color: 'var(--sol-text)', overflowWrap: 'anywhere' }}>{error.message}</p>
        <button type="button" onClick={() => location.reload()} className="chat-primary-button px-4 py-2 font-medium cursor-pointer">Reload</button>
      </div>
    )
  }
}
