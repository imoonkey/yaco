import { MessageSquareText, SquareTerminal } from 'lucide-react'
import { KEYS, withKeys } from '../lib/keys'
import { setAgentView, useAgentView } from './agentView'

/** Switches all agent panes between chat and terminal. Shows where it leads. */
export function AgentViewToggle() {
  const next = useAgentView() === 'chat' ? 'terminal' : 'chat'
  const Icon = next === 'chat' ? MessageSquareText : SquareTerminal
  const label = next === 'chat' ? 'Show chat' : 'Show terminal'
  return (
    <button
      type="button"
      onClick={() => setAgentView(next)}
      aria-label={label}
      title={withKeys(label, KEYS.agentView)}
      className="agent-view-toggle inline-flex items-center justify-center shrink-0 cursor-pointer rounded"
    >
      <Icon size={14} aria-hidden="true" />
    </button>
  )
}
