import { useState, type ReactNode } from 'react'
import type { AgentSession, BlockReason, PromptAnswer, PromptQuestion } from '../types'
import { PermissionCard } from './PermissionCard'
import { PlanCard } from './PlanCard'
import { FromSubagent, OpenTerminal, Reason, type OpenAgent } from './promptParts'
import { QuestionFields } from './QuestionFields'
import { isComplete, NO_CHOICE, updateChatSession, useChatSession, type PromptChoice } from './sessionStore'
import { answerPrompt } from '../hooks/useApi'
import { usePrompt } from './usePrompt'
import { showHidden } from './showHidden'
import { useReply, type ReplyTarget } from './useReply'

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

export function PromptCard({ session, visible, onOpenAgent }: { session: AgentSession; visible: boolean; onOpenAgent: OpenAgent }) {
  const { prompt, reload } = usePrompt(session.name, visible)
  const [answeredId, setAnsweredId] = useState<string | null>(null)
  const { unsureAnswer } = useChatSession(session.name)
  if (prompt?.id && prompt.id === answeredId) return null // Its agent goes on in a moment.
  const permission = prompt?.permission
  return (
    <>
      {unsureAnswer !== null && prompt !== null && unsureAnswer !== prompt.id && <UnsureAnswer />}
      {prompt?.id && prompt.questions
        ? (
          <QuestionCard
            key={prompt.id} handle={session.name} id={prompt.id} questions={prompt.questions} prompt={prompt}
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
            onAnswered={setAnsweredId} reload={reload} onOpenAgent={onOpenAgent}
          />
        )}
      {prompt?.id && prompt.isScrolledUp && (
        <button
          type="button" onClick={() => void answerPrompt(session.name, prompt.id!, { show: true }).then(reload, e => console.warn('[chat] cannot scroll the terminal down:', e))}
          className="chat-primary-button chat-question-button shrink-0 self-end mt-2 px-3 text-ui-md font-medium cursor-pointer"
        >
          Scroll terminal down
        </button>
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

const toAnswer = ({ options, other, text }: PromptChoice): PromptAnswer => (other ? { options, text: text.trim() } : { options })

interface QuestionCardProps extends ReplyTarget {
  questions: PromptQuestion[]
  onOpenAgent: OpenAgent
}

function QuestionCard({ handle, id, questions, prompt, onAnswered, reload, onOpenAgent }: QuestionCardProps) {
  const { choices } = useChatSession(handle)
  const list = choices[id] ?? questions.map(() => NO_CHOICE)
  const reply = useReply({ handle, id, prompt, onAnswered, reload })
  const { answerable, armed, sending } = reply

  const choose = (index: number, choice: PromptChoice) => {
    reply.clearError()
    updateChatSession(handle, s => ({ choices: { ...s.choices, [id]: list.map((held, i) => (i === index ? choice : held)) } }))
  }

  const { agentType, note } = prompt
  return (
    <div role="group" aria-label="Question of the agent" data-testid="chat-question" className="chat-blocked chat-question flex flex-col">
      <div className="min-h-0 overflow-y-auto overscroll-contain px-3 pt-2.5 flex flex-col gap-3">
        {agentType && <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}><FromSubagent prompt={prompt} onOpen={onOpenAgent} /></p>}
        {questions.map((question, i) => (
          <QuestionFields key={i} question={question} withHeader={questions.length > 1} choice={list[i]!} disabled={!answerable || sending} onChoose={choice => choose(i, choice)} />
        ))}
      </div>
      <div className="shrink-0 px-3 py-2 flex flex-wrap items-center justify-end gap-2">
        <div role="status" className="flex-1 basis-40 min-w-0 empty:hidden">
          {reply.problem ? <Reason text={reply.problem} /> : note && <Reason text={note} />}
        </div>
        {answerable && questions.length > 1 && (
          <p className="grow text-ui-md whitespace-nowrap" style={{ color: 'var(--sol-text)' }}>
            {list.filter(isComplete).length}/{questions.length} answered
          </p>
        )}
        <OpenTerminal primary={!answerable} />
        {answerable && (
          <button
            type="button"
            onClick={() => void reply.send({ answers: list.map(toAnswer) })}
            disabled={!armed || sending || !list.every(isComplete)}
            className="chat-primary-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
          >
            {sending ? 'Sending…' : 'Send answer'}
          </button>
        )}
      </div>
    </div>
  )
}
