// The chat above has the plan. -> See: doc/main/app/ui/chat-view.md#plans
import { OpenTerminal, Reason } from './promptParts'
import { MAX_ANSWER } from './QuestionFields'
import { NO_CHOICE, updateChatSession, useChatSession } from './sessionStore'
import { useReply, type ReplyTarget } from './useReply'

export function PlanCard(target: ReplyTarget) {
  const { handle, id } = target
  const { answerable, armed, sending, problem, send, clearError } = useReply(target)
  const { text } = useChatSession(handle).choices[id]?.[0] ?? NO_CHOICE
  const disabled = !armed || sending
  const write = (next: string) => {
    clearError()
    updateChatSession(handle, s => ({ choices: { ...s.choices, [id]: [{ options: [], other: true, text: next }] } }))
  }
  return (
    <div role="group" aria-label="Plan" data-testid="chat-plan" className="chat-blocked chat-question overflow-y-auto overscroll-contain px-3 py-2.5 flex flex-col gap-2">
      <p className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>Approve the plan?</p>
      {answerable && (
        <>
          <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}>After Approve, Claude asks before each edit. Terminal has the other choices. Refuse stops the turn.</p>
          <textarea
            rows={1} value={text} maxLength={MAX_ANSWER} disabled={sending}
            placeholder="Or say what to change" aria-label="What to change in the plan"
            onChange={e => write(e.target.value)}
            className="chat-question-input shrink-0 w-full py-1.5 resize-none bg-transparent text-ui-xl outline-none"
          />
          {text.length >= MAX_ANSWER && <Reason text={`At most ${MAX_ANSWER} characters. Check the end of the text.`} />}
        </>
      )}
      <div role="status" className="empty:hidden">{problem && <Reason text={problem} />}</div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <OpenTerminal primary={!answerable} />
        {answerable && text.trim() === '' && (
          <>
            <button
              type="button" onClick={() => void send({ decision: 'deny' })} disabled={disabled}
              className="chat-plain-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
            >
              Refuse
            </button>
            <button
              type="button" onClick={() => void send({ decision: 'allow' })} disabled={disabled}
              className="chat-primary-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
            >
              {sending ? 'Sending…' : 'Approve'}
            </button>
          </>
        )}
        {answerable && text.trim() !== '' && (
          <button
            type="button" onClick={() => void send({ decision: 'deny', text: text.trim() })} disabled={disabled}
            className="chat-primary-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
          >
            {sending ? 'Sending…' : 'Ask for changes'}
          </button>
        )}
      </div>
    </div>
  )
}
