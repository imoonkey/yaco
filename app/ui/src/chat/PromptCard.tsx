import { useState, type ReactNode } from 'react'
import type { AgentSession, BlockReason } from '../types'
import { PermissionCard, type SendAfter } from './PermissionCard'
import { PlanCard } from './PlanCard'
import { OpenTerminal, Reason, type OpenAgent } from './promptParts'
import { QuestionCard } from './QuestionCard'
import { useChatSession } from './sessionStore'
import { usePrompt } from './usePrompt'
import { showHidden } from './showHidden'

const BLOCK_TITLE: Record<BlockReason, string> = {
  permission: 'Needs approval',
  question: 'Has a question',
  trust: 'Asks if you trust this folder',
}

/** For an answer whose card is gone: the card itself says it too. */
export function UnsureAnswer() {
  return (
    <p role="alert" className="px-1 text-ui-md" style={{ color: 'var(--sol-status-warning)' }}>
      It is not certain that your answer arrived. Check Terminal.
    </p>
  )
}

interface PromptCardProps {
  session: AgentSession
  visible: boolean
  focused: boolean
  onOpenAgent: OpenAgent
  onSendAfter: SendAfter
}

export function PromptCard({ session, visible, focused, onOpenAgent, onSendAfter }: PromptCardProps) {
  const { prompt, reload } = usePrompt(session.name, visible)
  const [answeredId, setAnsweredId] = useState<string | null>(null)
  const { unsureAnswer } = useChatSession(session.name)
  if (prompt === null) return unsureAnswer === null ? null : <UnsureAnswer /> // The status is late.
  if (prompt?.id && prompt.id === answeredId) return null // Its agent goes on in a moment.
  const permission = prompt?.permission
  return (
    <>
      {unsureAnswer !== null && prompt && unsureAnswer !== prompt.id && <UnsureAnswer />}
      {prompt?.id && prompt.questions
        ? (
          <QuestionCard
            key={prompt.id} handle={session.name} id={prompt.id} questions={prompt.questions} prompt={prompt} focused={focused}
            onAnswered={setAnsweredId} reload={reload} onOpenAgent={onOpenAgent}
          />
        )
        : !prompt?.id || !permission
        ? <ReasonCard session={session} reason={prompt?.reason} patch={prompt?.patch} />
        : permission.kind === 'plan'
        ? <PlanCard key={prompt.id} plan={permission.plan} isMenu={permission.path === undefined} handle={session.name} id={prompt.id} prompt={prompt} onAnswered={setAnsweredId} reload={reload} />
        : (
          <PermissionCard
            key={prompt.id} handle={session.name} id={prompt.id} permission={permission} prompt={prompt}
            onAnswered={setAnsweredId} reload={reload} onOpenAgent={onOpenAgent} onSendAfter={onSendAfter}
          />
        )}
    </>
  )
}

/** The chat above has the whole plan. */
const isPlan = ({ blockReason, notice, provider }: AgentSession): boolean =>
  blockReason === 'permission' && notice?.startsWith(provider === 'codex' ? 'Plan:' : 'ExitPlanMode:') === true

function ReasonCard({ session, reason, patch }: { session: AgentSession; reason?: string; patch?: string }) {
  if (isPlan(session)) {
    return <BlockedCard title="Approve the plan?"><Reason text="Answer it in Terminal." /></BlockedCard>
  }
  return (
    <BlockedCard title={session.blockReason ? BLOCK_TITLE[session.blockReason] : 'Waits for you'}>
      {patch && <pre className="chat-permission-text max-h-[35vh] overflow-y-auto my-1.5">{showHidden(patch)}</pre>}
      {!patch && session.notice && <p className="chat-blocked-notice text-ui-md" style={{ color: 'var(--sol-text)' }}>{session.notice}</p>}
      {session.blockReason !== 'trust' && reason && <Reason text={reason} />}
    </BlockedCard>
  )
}

function BlockedCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="alert" className="chat-blocked flex flex-wrap items-center justify-end gap-x-3 gap-y-2 px-3 py-2.5">
      <div className="flex-1 basis-60 min-w-0">
        <p className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{title}</p>
        {children}
      </div>
      <OpenTerminal primary />
    </div>
  )
}
