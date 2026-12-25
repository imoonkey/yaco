import type { ButtonHTMLAttributes } from 'react'
import { SquareTerminal } from 'lucide-react'
import { answerPrompt } from '../hooks/useApi'
import type { ChatPrompt } from '../types'
import { setAgentView } from './agentView'

export type OpenAgent = (id: string) => void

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

export function ActionButton({ primary, ...button }: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return <button type="button" {...button} className={`${primary ? 'chat-primary-button' : 'chat-plain-button'} chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer`} />
}

export function OpenTerminal({ primary, onOpen = () => setAgentView('terminal') }: { primary: boolean; onOpen?: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`${primary ? 'chat-primary-button' : 'chat-plain-button'} chat-question-button shrink-0 inline-flex items-center gap-1.5 px-3 text-ui-md font-medium cursor-pointer`}
    >
      <SquareTerminal size={14} aria-hidden="true" /> Open Terminal
    </button>
  )
}

export function ScrollDown({ handle, id, reload }: { handle: string; id: string; reload(): Promise<void> }) {
  const scroll = () => answerPrompt(handle, id, { show: true }).then(reload, e => console.warn('[chat] cannot scroll the terminal down:', e))
  return <ActionButton primary onClick={() => void scroll()}>Scroll terminal down</ActionButton>
}
