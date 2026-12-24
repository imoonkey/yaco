// The transcript of one subagent, over the chat that started it. Nothing can be sent from
// here: the input box of the terminal is that of the main agent.
// -> See: doc/main/app/ui/chat-view.md#subagents
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import type { ChatPlace, FileRef } from './filePaths'
import { SubagentFacts, SubagentIcon } from './SubagentGroup'
import { MessageList } from './MessageList'
import { findSubagent, SUBAGENT_STATE_TEXT, type Subagent } from './subagents'
import type { Transcript } from './transcript'
import { useChatTranscript } from './useChatTranscript'

const NO_CALLS: ReadonlySet<string> = new Set()
const ignore = () => {}

interface SubagentViewProps {
  handle: string
  /** Of the subagent, or of the call that started it. */
  id: string
  /** Those that the log of its parent names. */
  agents: ReadonlyMap<string, Subagent>
  /** See `FoldContext`. */
  process: string | undefined
  visible: boolean
  place?: ChatPlace
  onOpenFile: (file: FileRef) => void
  onClose: () => void
}

export function SubagentView({ handle, id, agents, process, visible, place, onOpenFile, onClose }: SubagentViewProps) {
  const [nearStart, setNearStart] = useState(false)
  const [wantAll, setWantAll] = useState(false)
  const [openAgent, setOpenAgent] = useState<string | null>(null)
  /** While a call in the foreground runs, only the log of the subagent has both ids. */
  const [callId, setCallId] = useState<string>()
  const onRead = useCallback((read: Transcript) => setCallId(read.subagent?.callId), [])
  // Absent when the card of a nested one leads here: nothing tells its state, so it can go on.
  const agent = findSubagent(agents, id) ?? (callId === undefined ? undefined : agents.get(callId))
  const canGoOn = !agent || agent.state === 'running'
  const { page, failed } = useChatTranscript(handle, {
    agent: id, cached: null, visible, busy: canGoOn, wantOlder: nearStart, wantAll, onRead,
  })
  const back = useRef<HTMLButtonElement>(null)
  // Also when a nested one closes, so that Escape works again.
  useEffect(() => { if (openAgent === null) back.current?.focus({ preventScroll: true }) }, [openAgent])
  const { name = 'Subagent', role } = agent ?? page?.subagent ?? {}

  return (
    <section
      aria-label={`Subagent ${name}`} data-testid="chat-subagent-view"
      className="absolute inset-0 z-[5] flex flex-col" style={{ backgroundColor: 'var(--sol-editor-bg)' }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
    >
      <header className="chat-subagent-bar shrink-0">
        <div className="chat-column flex items-center gap-2 pr-3">
          <button ref={back} type="button" onClick={onClose} aria-label="Back" className="chat-subagent-back shrink-0 inline-flex items-center gap-1.5 px-3 text-ui-md cursor-pointer">
            <ArrowLeft size={14} aria-hidden="true" /> Back
          </button>
          {agent && <span role="img" aria-label={SUBAGENT_STATE_TEXT[agent.state]} className="shrink-0"><SubagentIcon state={agent.state} /></span>}
          <span className="min-w-0 truncate text-ui-md font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{name}</span>
          {role && <span className="min-w-0 truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>{role}</span>}
          <span className="flex-1" />
          {/* While it works, the last row of the messages has the clock. */}
          {agent && !canGoOn && <SubagentFacts agent={agent} />}
        </div>
      </header>
      {page
        ? (
          <MessageList
            // The place where the user reads is kept by name, and this is not that of the session.
            key={page.epoch} handle={handle} placeKey={`${handle} ${id}`} page={page} sent={[]} preview={null} busy={canGoOn} turnOpen={canGoOn}
            work={agent?.state === 'running' ? { turnStart: agent.startedAt, tools: [] } : null} running={NO_CALLS} process={process} visible={visible} openAgent={openAgent} onOpenAgent={setOpenAgent}
            place={place} onOpenFile={onOpenFile} onNearStart={setNearStart} onWantAll={setWantAll} onDismiss={ignore} onAnswer={null}
          />
        )
        : (
          <div className="flex-1 flex items-center justify-center text-ui-md" style={{ color: 'var(--sol-text)' }}>
            {failed ? 'No transcript found. Trying again…' : 'Loading…'}
          </div>
        )}
    </section>
  )
}
