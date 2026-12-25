// The chat above normally has the plan. -> See: doc/main/app/ui/chat-view.md#plans
import { chatMarkdown } from './chatMarkdown'
import { MarkdownText } from './MarkdownText'
import { OpenTerminal, Reason, ScrollDown } from './promptParts'
import { MAX_ANSWER } from './QuestionFields'
import { NO_CHOICE, updateChatSession, useChatSession } from './sessionStore'
import { useReply, type ReplyTarget } from './useReply'

const render = chatMarkdown(undefined)

/** `isMenu`: Codex, whose turn is over. It takes no text, and the next message can change the plan. */
export function PlanCard({ plan, isMenu, ...target }: ReplyTarget & { plan: string; isMenu: boolean }) {
  const { handle, id } = target
  const { answerable, armed, sending, problem, send, clearError } = useReply(target)
  const { choices, page } = useChatSession(handle)
  const { text } = choices[id]?.[0] ?? NO_CHOICE
  // Claude can log the plan from before its last change: only the request surely has the right one.
  const last = page?.items.findLast(item => item.kind === 'assistant')
  const isAbove = last?.text === plan.trim()
  const other = target.prompt.otherApproval
  const disabled = !armed || sending
  const write = (next: string) => {
    clearError()
    updateChatSession(handle, s => ({ choices: { ...s.choices, [id]: [{ options: [], other: true, text: next }] } }))
  }
  return (
    <div role="group" aria-label="Plan" data-testid="chat-plan" className="chat-blocked chat-question overflow-y-auto overscroll-contain px-3 py-2.5 flex flex-col gap-2">
      <p className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{isMenu ? 'Implement this plan?' : 'Approve the plan?'}</p>
      {!isAbove && (
        <>
          {last?.isPlan && <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}>The chat above does not have this version:</p>}
          <MarkdownText text={plan} render={render} />
        </>
      )}
      {answerable && (
        <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}>
          {isAbove && 'The plan is the last text of the chat. '}
          {isMenu
            ? 'To change it, stay in Plan mode and write a message.'
            : `After Approve, Claude asks before each edit. ${other ? '' : 'Terminal has the other choices. '}Refuse stops the turn.`}
        </p>
      )}
      {answerable && !isMenu && (
        <>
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
        <OpenTerminal primary={!answerable && !target.prompt.isScrolledUp} />
        {target.prompt.isScrolledUp && <ScrollDown {...target} />}
        {answerable && text.trim() === '' && (
          <>
            {other && (
              <button
                type="button" onClick={() => void send({ decision: 'allow', row: other.row })} disabled={disabled} aria-label={other.row}
                className="chat-plain-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
              >
                <span className="hidden @2xl:inline">{other.row}</span><span className="@2xl:hidden">{other.label}</span>
              </button>
            )}
            <button
              type="button" onClick={() => void send({ decision: 'deny' })} disabled={disabled}
              className="chat-plain-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
            >
              {isMenu ? 'Stay in Plan mode' : 'Refuse'}
            </button>
            <button
              type="button" onClick={() => void send({ decision: 'allow' })} disabled={disabled}
              className="chat-primary-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer"
            >
              {sending ? 'Sending…' : isMenu ? 'Implement' : 'Approve'}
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
