// The parts that the cards of a blocked agent share.
import { SquareTerminal } from 'lucide-react'
import { setAgentView } from './agentView'

export function Reason({ text }: { text: string }) {
  return <p className="text-ui-md" style={{ color: 'var(--sol-status-warning)' }}>{text}</p>
}

export function OpenTerminal({ primary }: { primary: boolean }) {
  return (
    <button
      type="button"
      onClick={() => setAgentView('terminal')}
      className={`${primary ? 'chat-primary-button' : 'chat-plain-button'} chat-question-button shrink-0 inline-flex items-center gap-1.5 px-3 text-ui-md font-medium cursor-pointer`}
    >
      <SquareTerminal size={14} aria-hidden="true" /> Open Terminal
    </button>
  )
}
