import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import type { PromptAnswer, PromptQuestion } from '../types'
import { FromSubagent, OpenTerminal, Reason, ScrollDown, type OpenAgent } from './promptParts'
import { QuestionFields } from './QuestionFields'
import { isComplete, NO_CHOICE, updateChatSession, useChatSession, withOption, type PromptChoice } from './sessionStore'
import { useQuestionKeys } from './useQuestionKeys'
import { useReply, type ReplyTarget } from './useReply'

/** The user sees what they chose before the next question comes. */
const SEEN_MS = 200
/** The second tap of a double tap is not for the next question, or for Send. */
const SECOND_TAP_MS = 400

const toAnswer = ({ options, other, text }: PromptChoice): PromptAnswer => (other ? { options, text: text.trim() } : { options })

interface QuestionCardProps extends ReplyTarget {
  questions: PromptQuestion[]
  /** Its pane has the keys. */
  focused: boolean
  onOpenAgent: OpenAgent
}

export function QuestionCard({ handle, id, questions, prompt, focused, onAnswered, reload, onOpenAgent }: QuestionCardProps) {
  const { choices } = useChatSession(handle)
  const list = choices[id] ?? questions.map(() => NO_CHOICE)
  const reply = useReply({ handle, id, prompt, onAnswered, reload })
  const { answerable, armed, sending } = reply
  const cardRef = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(() => Math.max(0, list.findIndex(choice => !isComplete(choice))))
  const movedAt = useRef(0)
  const next = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(next.current), [])

  const question = questions[at]!
  const choice = list[at]!
  const isLast = at === questions.length - 1
  const disabled = !answerable || sending
  const canGoOn = isLast ? armed && !sending && list.every(isComplete) : isComplete(choice)

  const go = useCallback((to: number) => {
    clearTimeout(next.current)
    movedAt.current = Date.now()
    setAt(to)
    // The field that has the focus goes away. The user can also be in another one by now.
    const card = cardRef.current!
    if (card.contains(document.activeElement)) card.focus({ preventScroll: true })
  }, [])
  /** `detail` is 0 for a click by the keyboard. */
  const dropSecondTap = (e: MouseEvent) => {
    if (e.detail === 0 || Date.now() - movedAt.current >= SECOND_TAP_MS) return
    e.preventDefault()
    e.stopPropagation()
  }

  const choose = (changed: PromptChoice) => {
    if (changed.other) clearTimeout(next.current)
    reply.clearError()
    updateChatSession(handle, s => ({ choices: { ...s.choices, [id]: list.map((held, i) => (i === at ? changed : held)) } }))
  }
  const pick = () => {
    if (question.multiSelect || isLast) return
    clearTimeout(next.current)
    next.current = setTimeout(() => go(at + 1), SEEN_MS)
  }
  const onDigit = (index: number) => {
    if (index === question.options.length) return cardRef.current!.querySelector('textarea')!.focus()
    if (index > question.options.length) return
    choose(withOption(question, choice, index))
    if (!question.multiSelect && !isLast) go(at + 1)
  }
  const goOn = () => {
    if (!canGoOn) return
    if (isLast) void reply.send({ answers: list.map(toAnswer) })
    else go(at + 1)
  }
  useQuestionKeys(cardRef, focused && !disabled, { onDigit, onGoOn: goOn })

  const { agentType, note } = prompt
  return (
    <div ref={cardRef} tabIndex={-1} onClickCapture={dropSecondTap} role="group" aria-label="Question of the agent" data-testid="chat-question" data-asking className="chat-blocked chat-question flex flex-col">
      <div key={at} className="min-h-0 overflow-y-auto overscroll-contain px-3 pt-2.5 flex flex-col gap-3">
        {agentType && <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}><FromSubagent prompt={prompt} onOpen={onOpenAgent} /></p>}
        <QuestionFields question={question} withHeader={questions.length > 1} choice={choice} disabled={disabled} onChoose={choose} onPick={pick} />
      </div>
      <div className="shrink-0 px-3 py-2 flex flex-wrap items-center justify-end gap-2">
        <div role="status" className="flex-1 basis-40 min-w-0 empty:hidden">
          {reply.problem ? <Reason text={reply.problem} /> : note && <Reason text={note} />}
        </div>
        {questions.length > 1 && (
          <p className="grow text-ui-md whitespace-nowrap" style={{ color: 'var(--sol-text)' }}>{at + 1} of {questions.length}</p>
        )}
        <OpenTerminal primary={!answerable && !prompt.isScrolledUp} />
        {prompt.isScrolledUp && <ScrollDown handle={handle} id={id} reload={reload} />}
        {at > 0 && (
          <button
            type="button" onClick={() => go(at - 1)} disabled={sending}
            className="chat-plain-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
          >
            Back
          </button>
        )}
        {(answerable || !isLast) && (
          <button
            type="button" onClick={answerable ? goOn : () => go(at + 1)} disabled={answerable && !canGoOn}
            className={`${answerable ? 'chat-primary-button' : 'chat-plain-button'} chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer`}
          >
            {sending ? 'Sending…' : isLast ? 'Send answer' : 'Next'}
          </button>
        )}
      </div>
    </div>
  )
}
