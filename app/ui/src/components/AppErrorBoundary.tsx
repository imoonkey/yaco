// Without it React removes the whole app after an error while drawing.
import { Component, useEffect, useState, type ReactNode } from 'react'
import { useFrozenHistory } from '../hooks/useBackLayer'
import { isReloading } from '../lib/staleBuild'

const SLOW_RELOAD_MS = 3000

const ReloadButton = () => (
  <button type="button" onClick={() => location.reload()} className="chat-primary-button px-4 py-2 font-medium cursor-pointer">Reload</button>
)

function Reloading() {
  const [isSlow, setSlow] = useState(false)
  useFrozenHistory()
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_RELOAD_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div className="flex flex-col items-center justify-center gap-3 h-full text-ui-md" style={{ color: 'var(--sol-text)' }}>
      Loading the new version…
      {isSlow && <ReloadButton />}
    </div>
  )
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    if (isReloading()) return <Reloading />
    return (
      <div role="alert" className="flex flex-col items-center justify-center gap-3 h-full p-6 text-center text-ui-md" style={{ color: 'var(--sol-text-dark)' }}>
        <p className="font-semibold">The app stopped because of an error.</p>
        <p className="select-text" style={{ color: 'var(--sol-text)', overflowWrap: 'anywhere' }}>{error.message}</p>
        <ReloadButton />
      </div>
    )
  }
}
