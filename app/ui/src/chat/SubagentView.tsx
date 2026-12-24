// The transcript of one subagent, over the chat that started it. Nothing can be sent from
// here: the input box of the terminal is that of the main agent.
// -> See: doc/main/app/ui/chat-view.md#subagents
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import type { ChatPlace, FileRef } from './filePaths'
import { SubagentFacts, SubagentIcon } from './SubagentGroup'
import { MessageList } from './MessageList'
import type { Subagent } from './subagents'
import { useChatTranscript } from './useChatTranscript'

const NO_CALLS: ReadonlySet<string> = new Set()
const ignore = () => {}

interface SubagentViewProps {
  handle: string
  /** Of the subagent, or of the call that started it. */
  id: string
  /** What the log of its parent tells. Absent when that does not name it. */
  agent: Subagent | undefined
  /** See `FoldContext`. */
  process: string | undefined
  visible: boolean
  place?: ChatPlace
  onOpenFile: (file: FileRef) => void
  onClose: () => void
}

export function SubagentView({ handle, id, agent, process, visible, place, onOpenFile, onClose }: SubagentViewProps) {
  const [nearStart, setNearStart] = useState(false)
  const [wantAll, setWantAll] = useState(false)
  const [openAgent, setOpenAgent] = useState<string | null>(null)
  const isWorking = agent?.state === 'running'
  const { page, failed } = useChatTranscript(handle, {
    agent: id, cached: null, visible, busy: isWorking, wantOlder: nearStart, wantAll, onRead: ignore,
  })
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => back.current?.focus({ preventScroll: true }), [])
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
          {agent && <SubagentIcon state={agent.state} />}
          <span className="min-w-0 truncate text-ui-md font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{name}</span>
          {role && <span className="min-w-0 truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>{role}</span>}
          <span className="flex-1" />
          {/* While it works, the last row of the messages has the clock. */}
          {agent && !isWorking && <SubagentFacts agent={agent} />}
        </div>
      </header>
      {page
        ? (
          <MessageList
            // The place where the user reads is kept by name, and this is not that of the session.
            key={page.epoch} handle={handle} placeKey={`${handle} ${id}`} page={page} sent={[]} preview={null} busy={isWorking} turnOpen={isWorking}
            work={isWorking ? { turnStart: agent.startedAt, tools: [] } : null} running={NO_CALLS} process={process} visible={visible} openAgent={openAgent} onOpenAgent={setOpenAgent}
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
