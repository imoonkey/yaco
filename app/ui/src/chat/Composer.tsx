// The message box and its foot row: what the session does now, Stop and Send.
//
// The foot row always has the same height. The list above is anchored at its
// bottom, so a row that comes and goes would move the text that the user reads.
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, Square } from 'lucide-react'

const MAX_HEIGHT_PX = 168

export interface ComposerProps {
  draft: string
  onDraftChange: (text: string) => void
  onSend: () => void
  /** Null when there is nothing to stop. */
  onStop: (() => void) | null
  /** Takes the Tab key; null leaves it to the browser. */
  onTab: (() => void) | null
  stopDisabled: boolean
  disabled: boolean
  /** A message or a Stop is on its way to the terminal; typing goes on. */
  sending: boolean
  placeholder: string
  status: ReactNode
  /** Enter sends; without it Enter is a new line, for a phone keyboard. */
  enterSends: boolean
  /** The pane has the workspace focus, so the input takes the keyboard. */
  focused: boolean
}

export function Composer({
  draft, onDraftChange, onSend, onStop, onTab, stopDisabled, disabled, sending, placeholder, status, enterSends, focused,
}: ComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const canSend = !disabled && !sending && draft.trim() !== ''

  useLayoutEffect(() => {
    const input = inputRef.current!
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, MAX_HEIGHT_PX)}px`
  }, [draft])

  // A disabled input cannot take the focus, so it is due again when the input is
  // enabled — unless the user has put it somewhere else since.
  const wasFocused = useRef(false)
  useEffect(() => {
    const elsewhere = wasFocused.current && document.activeElement !== document.body
    wasFocused.current = focused
    if (focused && !disabled && !elsewhere) inputRef.current!.focus({ preventScroll: true })
  }, [focused, disabled])

  const onKeyDown = (e: KeyboardEvent) => {
    // An IME uses Enter to accept its candidate; 229 is Safari's word for it.
    const composing = e.nativeEvent.isComposing || e.keyCode === 229
    if (e.key === 'Tab' && !e.shiftKey && !composing && onTab) {
      e.preventDefault()
      onTab()
      return
    }
    if (e.key !== 'Enter' || e.shiftKey || composing || !enterSends) return
    e.preventDefault()
    if (canSend) onSend()
  }

  return (
    <div className="chat-composer flex flex-col" data-disabled={disabled || undefined}>
      <textarea
        ref={inputRef}
        rows={1}
        value={draft}
        onChange={e => onDraftChange(e.target.value)}
        onKeyDown={onKeyDown}
        disabled={disabled}
        placeholder={placeholder}
        aria-label="Message"
        className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-ui-xl outline-none"
      />
      <div className="flex items-center gap-2 h-10 pl-3 pr-1.5">
        <div role="status" className="flex-1 min-w-0 flex items-center gap-1.5 text-ui-md">{status}</div>
        {onStop && (
          <button type="button" onClick={onStop} disabled={stopDisabled} aria-label="Stop" title="Stop" className="chat-round-button" data-variant="stop">
            <Square size={11} fill="currentColor" aria-hidden="true" />
          </button>
        )}
        <button type="button" onClick={onSend} disabled={!canSend} aria-label="Send" title="Send" className="chat-round-button" data-variant="send">
          <ArrowUp size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
