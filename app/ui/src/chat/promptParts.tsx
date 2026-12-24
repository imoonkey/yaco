// The parts that the cards of a blocked agent share.
import { SquareTerminal } from 'lucide-react'
import type { ChatPrompt } from '../types'
import { setAgentView } from './agentView'

/** Shows the transcript of the subagent with this id. */
export type OpenAgent = (id: string) => void

/** Who asks, when it is not the main agent. Its transcript says why. */
export function FromSubagent({ prompt: { agentType, agentId }, onOpen }: { prompt: ChatPrompt; onOpen: OpenAgent }) {
  if (!agentType) return null
  if (!agentId) return <>From a subagent ({agentType}). </>
  return (
    <>
      <button type="button" onClick={() => onOpen(agentId)} className="chat-from-subagent cursor-pointer">From a subagent ({agentType})</button>
      {'. '}
    </>
  )
}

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
