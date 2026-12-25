import type { SessionContext } from './transcript'

const KIND = { shell: 'Shell', monitor: 'Monitor', agent: 'Agent' }

export function BackgroundList({ running }: { running: NonNullable<SessionContext['running']> }) {
  return (
    <ul>
      {running.map(({ kind, description, command }, i) => (
        <li key={i} className="flex gap-2 px-2 py-1 text-ui-md">
          <span className="chat-picker-detail w-14 shrink-0">{KIND[kind]}</span>
          <span className="min-w-0 flex-1">
            <span className="block" style={{ color: 'var(--sol-text-dark)' }}>{description ?? (command ? null : 'It has no description.')}</span>
            {command && <code className="block text-ui-sm break-words whitespace-pre-wrap">{command}</code>}
          </span>
        </li>
      ))}
    </ul>
  )
}
