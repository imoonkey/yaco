import { useRef, useState } from 'react'
import { Pencil } from 'lucide-react'
import { useArmed } from './useArmed'
import { showHidden } from '../chat/showHidden'
import { SESSION_LIMIT_MS, toastFailure, write } from '../lib/write'
import type { AttentionItem } from '../hooks/useAttention'

export function AskOptions({ item, ask, rows, onWrite }: {
  item: AttentionItem
  ask: NonNullable<AttentionItem['ask']>
  /** Changes with each change of the list. */
  rows: string
  onWrite: (item: AttentionItem) => void
}) {
  const { generation, message } = item
  const top = useRef<HTMLDivElement>(null)
  const armed = useArmed(top, rows)
  const [sending, setSending] = useState(false)
  const answer = async (option: number) => {
    setSending(true)
    try {
      await write('POST', '/api/attention/answer', { generation, option }, SESSION_LIMIT_MS)
    } catch (e) {
      toastFailure('send the answer', e, generation) // In the row it would move the buttons below.
      setSending(false)
    }
  }
  return (
    <>
      <div ref={top} className="text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>No answer: {showHidden(ask.otherwise)}</div>
      {ask.options.length > 0 && (
        <div role="group" aria-label={`Answers: ${message}`} className="flex flex-wrap gap-2 pt-1.5 pb-0.5" onClick={(e) => e.stopPropagation()}>
          {ask.options.map(({ label, final }, i) => (
            <button
              key={i} type="button" disabled={sending} aria-disabled={!armed}
              onClick={() => { if (armed) void answer(i) }}
              className="chat-plain-button chat-choice px-3 text-left text-ui-md font-medium cursor-pointer"
              style={i === 0 && !final ? { color: 'var(--sol-blue)', borderColor: 'var(--sol-blue)' } : undefined}
            >
              {showHidden(label)}
            </button>
          ))}
        </div>
      )}
      <button
        type="button" disabled={sending} aria-disabled={!armed}
        onClick={(e) => { e.stopPropagation(); if (armed) onWrite(item) }}
        className="ask-write flex items-center gap-1.5 text-ui-sm cursor-pointer"
      >
        <Pencil size={11} aria-hidden="true" /> Write an answer
      </button>
    </>
  )
}
