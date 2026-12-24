// The message box and its foot row: a problem of the session, Stop, the mic and Send.
//
// The foot row always has the same height. The list above is anchored at its
// bottom, so a row that comes and goes would move the text that the user reads.
import { isTyping } from '../lib/typing'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, Square } from 'lucide-react'
import { useDictationField } from './dictation'
import { pasteImages } from './images'
import { AttachButton, DraftImages } from './ImageStrip'
import { PickerList } from './PickerList'
import type { ChatItem } from './transcript'
import { optionId, usePicker } from './usePicker'
import { usePromptHistory } from './usePromptHistory'
import { MicButton, TakeFailure, TakeStatus, type ChatVoice } from './VoiceTake'

const MAX_HEIGHT_PX = 168

export interface ComposerProps {
  /** The session that the draft is for. */
  handle: string
  voice: ChatVoice
  draft: string
  onDraftChange: (text: string) => void
  /** Names of the images that go with the draft. */
  images: string[]
  /** How many more are on their way to the server. */
  uploading: number
  /** The transcript, whose prompts the Up key brings back. */
  items: ChatItem[]
  onSend: () => void
  /** Null when there is nothing to stop. */
  onStop: (() => void) | null
  /** Takes the Tab key; null leaves it to the browser. */
  onTab: (() => void) | null
  stopDisabled: boolean
  disabled: boolean
  /** A message or a Stop is on its way to the terminal, or the log is not read yet;
   *  typing goes on. */
  sending: boolean
  placeholder: string
  status: ReactNode
  /** Enter sends; without it Enter is a new line, for a phone keyboard. */
  enterSends: boolean
  /** The pane has the workspace focus, so the input takes the keyboard. */
  focused: boolean
  /** The pane got its focus with no act of the user: leave the keyboard in an input. */
  passive?: boolean
}

export function Composer({
  handle, voice, draft, onDraftChange, images, uploading, items, onSend, onStop, onTab, stopDisabled, disabled, sending, placeholder, status, enterSends, focused, passive,
}: ComposerProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const footRef = useRef<HTMLDivElement>(null)
  const { track, focusInput, inputProps } = useDictationField(handle, inputRef, draft)
  const { picker, ...pickerInput } = usePicker(handle, draft, !disabled)
  const recallPrompt = usePromptHistory(handle, draft, items)
  const listId = useId()
  const canSend = !disabled && !sending && uploading === 0 && (draft.trim() !== '' || images.length > 0)

  const fitHeight = useCallback(() => {
    const input = inputRef.current!
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, MAX_HEIGHT_PX)}px`
  }, [])
  useLayoutEffect(fitHeight, [draft, fitHeight])
  // Another width wraps the draft again. The foot row has that width, and a height that
  // the fit does not change.
  useEffect(() => {
    const observer = new ResizeObserver(fitHeight)
    observer.observe(footRef.current!)
    return () => observer.disconnect()
  }, [fitHeight])

  // A disabled input cannot take the focus, so it is due again when the input is
  // enabled — unless the user has put it somewhere else since.
  const wasFocused = useRef(false)
  useEffect(() => {
    const elsewhere = wasFocused.current && document.activeElement !== document.body
    wasFocused.current = focused
    if (focused && !disabled && !elsewhere && !(passive && isTyping())) focusInput()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new `focusInput` or `passive` is no reason to take the focus
  }, [focused, disabled])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // An IME uses Enter to accept its candidate; 229 is Safari's word for it.
    const composing = e.nativeEvent.isComposing || e.keyCode === 229
    if (!composing && (pickerInput.onKeyDown(e) || recallPrompt(e))) return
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
    <div className="chat-composer relative flex flex-col" data-disabled={disabled || undefined}>
      {picker && <PickerList id={listId} picker={picker} />}
      <DraftImages handle={handle} images={images} uploading={uploading} />
      <textarea
        ref={inputRef}
        rows={1}
        value={draft}
        {...inputProps}
        onChange={e => { track(e); pickerInput.onType(e); onDraftChange(e.target.value) }}
        onSelect={e => { track(e); pickerInput.onCaret(e) }}
        onFocus={pickerInput.onFocus}
        onBlur={pickerInput.onBlur}
        onKeyDown={onKeyDown}
        onPaste={e => pasteImages(handle, e)}
        disabled={disabled}
        placeholder={placeholder}
        aria-label="Message"
        aria-autocomplete="list"
        aria-controls={picker ? listId : undefined}
        aria-activedescendant={picker ? optionId(listId, picker.active) : undefined}
        className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-ui-xl outline-none"
      />
      <TakeFailure voice={voice} handle={handle} />
      <div ref={footRef} className="flex items-center gap-2 h-10 pl-3 pr-1.5">
        {voice.session !== null
          ? <TakeStatus voice={voice} handle={handle} />
          : <div role="status" className="flex-1 min-w-0 flex items-center gap-1.5 text-ui-md">{status}</div>}
        {onStop && (
          <button type="button" onClick={onStop} disabled={stopDisabled} aria-label="Stop" title="Stop" className="chat-round-button" data-variant="stop">
            <Square size={11} fill="currentColor" aria-hidden="true" />
          </button>
        )}
        <AttachButton handle={handle} disabled={disabled} onAttached={() => { if (enterSends) focusInput() }} />
        {voice.available && <MicButton voice={voice} handle={handle} />}
        <button type="button" onClick={onSend} disabled={!canSend} aria-label="Send" title="Send" className="chat-round-button" data-variant="send">
          <ArrowUp size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
