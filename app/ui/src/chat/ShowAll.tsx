import type { WholeText } from './wholeText'

export function ShowAll({ load, isLoading, error }: WholeText) {
  return (
    <>
      {' '}
      <button type="button" disabled={isLoading} className="chat-show-all" onClick={e => void load!(e.currentTarget).catch(() => {})}>{isLoading ? 'Loading…' : 'Show all'}</button>
      {error && <span role="alert" style={{ color: 'var(--sol-status-error)' }}> {error}</span>}
    </>
  )
}
