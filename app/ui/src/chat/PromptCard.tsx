// What a blocked agent waits for. A question can be answered here: the options as in the
// terminal, and one Send for all. Everything else is answered in Terminal.
// -> See: doc/main/app/ui/chat-view.md#questions
import { useEffect, useId, useState } from 'react'
import { SquareTerminal } from 'lucide-react'
import { answerPrompt } from '../hooks/useApi'
import { ApiError } from '../lib/apiError'
import type { AgentSession, BlockReason, ChatPrompt, PromptAnswer, PromptQuestion } from '../types'
import { setAgentView } from './agentView'
import { showHidden } from './showHidden'
import { updateChatSession, useChatSession, type PromptChoice } from './sessionStore'
import { usePrompt } from './usePrompt'

/** A double tap on one card must not answer the next one. */
const ARM_MS = 600
/** The limit of `yaco agent answer`. */
const MAX_TEXT = 500

const BLOCK_TITLE: Record<BlockReason, string> = {
  permission: 'Needs approval',
  question: 'Has a question',
  trust: 'Asks if you trust this folder',
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** For an answer whose card is gone: the card itself says it too. */
export function UnsureAnswer() {
  return (
    <p role="alert" className="px-1 text-ui-md" style={{ color: 'var(--sol-status-warning)' }}>
      It is not certain that your answer arrived. Check Terminal.
    </p>
  )
}

export function PromptCard({ session, visible }: { session: AgentSession; visible: boolean }) {
  const { prompt, reload } = usePrompt(session.name, visible)
  const [answeredId, setAnsweredId] = useState<string | null>(null)
  const { unsureAnswer } = useChatSession(session.name)
  if (prompt?.id && prompt.id === answeredId) return null // Its agent goes on in a moment.
  return (
    <>
      {unsureAnswer !== null && prompt !== null && unsureAnswer !== prompt.id && <UnsureAnswer />}
      {prompt?.id && prompt.questions
        ? (
          <QuestionCard
            key={prompt.id} handle={session.name} id={prompt.id} questions={prompt.questions} prompt={prompt}
            onAnswered={setAnsweredId} reload={reload}
          />
        )
        : <ReasonCard session={session} reason={prompt?.reason} />}
    </>
  )
}

/** It is answered in Terminal. */
function ReasonCard({ session, reason }: { session: AgentSession; reason?: string }) {
  return (
    <div role="alert" className="chat-blocked flex items-center gap-3 px-3 py-2.5">
      <div className="flex-1 min-w-0">
        <p className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>
          {session.blockReason ? BLOCK_TITLE[session.blockReason] : 'Waits for you'}
        </p>
        {session.notice && <p className="chat-blocked-notice text-ui-md" style={{ color: 'var(--sol-text)' }}>{session.notice}</p>}
        {session.blockReason === 'question' && reason && <Reason text={reason} />}
      </div>
      <OpenTerminal primary />
    </div>
  )
}

const NO_CHOICE: PromptChoice = { options: [], other: false, text: '' }

const toAnswer = ({ options, other, text }: PromptChoice): PromptAnswer => (other ? { options, text: text.trim() } : { options })
const isComplete = ({ options, other, text }: PromptChoice) => (other ? text.trim() !== '' : options.length > 0)

interface QuestionCardProps {
  handle: string
  id: string
  questions: PromptQuestion[]
  prompt: ChatPrompt
  onAnswered(id: string): void
  reload(): Promise<void>
}

function QuestionCard({ handle, id, questions, prompt, onAnswered, reload }: QuestionCardProps) {
  const { choices } = useChatSession(handle)
  const list = choices[id] ?? questions.map(() => NO_CHOICE)
  const [armed, setArmed] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Keys went out: whatever a later look says, it is finished in Terminal. */
  const [closed, setClosed] = useState<string | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_MS)
    return () => clearTimeout(timer)
  }, [])

  const choose = (index: number, choice: PromptChoice) => {
    setError(null)
    updateChatSession(handle, s => ({ choices: { ...s.choices, [id]: list.map((held, i) => (i === index ? choice : held)) } }))
  }
  const send = async () => {
    setError(null)
    setSending(true)
    updateChatSession(handle, () => ({ unsureAnswer: null }))
    try {
      await answerPrompt(handle, id, list.map(toAnswer))
      updateChatSession(handle, s => ({ choices: Object.fromEntries(Object.entries(s.choices).filter(([key]) => key !== id)) }))
      onAnswered(id)
    } catch (e) {
      const isClosed = e instanceof ApiError && Boolean(e.body.partial || e.body.unknown)
      const refused = e instanceof ApiError && e.status < 500 && !isClosed
      if (!refused) updateChatSession(handle, () => ({ unsureAnswer: id }))
      if (isClosed) setClosed(errorText(e))
      else {
        // A lost response can hide an answer that arrived. To send it again is safe.
        setError(`${refused ? 'Not sent' : 'Not confirmed'}: ${errorText(e)}`)
        await reload()
      }
    } finally {
      setSending(false)
    }
  }

  const { agentType, note } = prompt
  const reason = closed ?? prompt.reason
  const answerable = prompt.answerable && closed === null
  return (
    <div role="group" aria-label="Question of the agent" data-testid="chat-question" className="chat-blocked chat-question flex flex-col">
      <div className="min-h-0 overflow-y-auto overscroll-contain px-3 pt-2.5 flex flex-col gap-3">
        {agentType && <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}>From a subagent ({agentType})</p>}
        {questions.map((question, i) => (
          <Question key={i} question={question} withHeader={questions.length > 1} choice={list[i]!} disabled={!answerable || sending} onChoose={choice => choose(i, choice)} />
        ))}
      </div>
      <div className="shrink-0 px-3 py-2 flex flex-wrap items-center justify-end gap-2">
        <div role="status" className="flex-1 basis-40 min-w-0 empty:hidden">
          {reason ? <Reason text={reason} />
            : error ? <Reason text={error} />
            : note && <Reason text={note} />}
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
            onClick={() => void send()}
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

interface QuestionProps {
  question: PromptQuestion
  /** With several questions the terminal shows it as the name of a tab. */
  withHeader: boolean
  choice: PromptChoice
  disabled: boolean
  onChoose(choice: PromptChoice): void
}

function Question({ question: { header, question, options, multiSelect }, withHeader, choice, disabled, onChoose }: QuestionProps) {
  const name = useId()
  const type = multiSelect ? 'checkbox' : 'radio'
  const toggle = (index: number) => {
    if (!multiSelect) return onChoose({ ...choice, options: [index], other: false })
    const { options: held } = choice
    onChoose({ ...choice, options: held.includes(index) ? held.filter(i => i !== index) : [...held, index] })
  }
  const setOther = (other: boolean, text = choice.text) =>
    onChoose({ options: multiSelect || !other ? choice.options : [], other, text })
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="chat-question-text text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>
        {withHeader && header && <span className="block text-ui-md font-medium" style={{ color: 'var(--sol-text)' }}>{showHidden(header)}</span>}
        {showHidden(question)}
      </legend>
      {options.map(({ label, description }, i) => (
        <label key={i} className="chat-question-row flex items-start gap-2.5">
          <input type={type} name={name} checked={choice.options.includes(i)} onChange={() => toggle(i)} />
          <span className="min-w-0">
            <span className="chat-question-text block text-ui-lg" style={{ color: 'var(--sol-text-dark)' }}>{showHidden(label)}</span>
            {description && <span className="chat-question-text block text-ui-md" style={{ color: 'var(--sol-text)' }}>{showHidden(description)}</span>}
          </span>
        </label>
      ))}
      <div className="chat-question-row flex items-start gap-2.5">
        <input
          type={type} name={name} checked={choice.other} aria-label="Something else"
          onChange={() => setOther(multiSelect ? !choice.other : true)}
        />
        <textarea
          rows={1}
          value={choice.text}
          maxLength={MAX_TEXT}
          placeholder="Something else"
          aria-label={`Your own answer: ${withHeader && header ? `${header}, ` : ''}${question}`}
          onChange={e => setOther(e.target.value !== '', e.target.value)}
          className="chat-question-input flex-1 min-w-0 resize-none bg-transparent text-ui-xl outline-none"
        />
      </div>
    </fieldset>
  )
}

function Reason({ text }: { text: string }) {
  return <p className="text-ui-md" style={{ color: 'var(--sol-status-warning)' }}>{text}</p>
}

function OpenTerminal({ primary }: { primary: boolean }) {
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
