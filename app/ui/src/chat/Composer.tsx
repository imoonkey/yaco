// The foot row always has the same height: the list above is anchored at its bottom, so a row that
// comes and goes would move the text that the user reads.
import { isTypingEarly } from '../lib/earlyTyping'
import { isImeKey, isTyping } from '../lib/typing'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, Square } from 'lucide-react'
import { setDraftAt, useDictationField } from './dictation'
import { pasteFiles } from './images'
import { AttachButton, DraftImages } from './ImageStrip'
import { PickerList } from './PickerList'
import type { ChatItem } from './transcript'
import { optionId, usePicker } from './usePicker'
import { usePromptHistory } from './usePromptHistory'
import { MicButton, TakeFailure, TakeStatus, type ChatVoice } from './VoiceTake'

export interface ComposerProps {
  handle: string
  voice: ChatVoice
  draft: string
  onDraftChange: (text: string) => void
  images: string[]
  uploading: number
  items: ChatItem[]
  onSend: () => void
  onStop: (() => void) | null
  onTab: (() => void) | null
  stopDisabled: boolean
  /** Nothing can be sent. */
  disabled: boolean
  /** Text can still be typed for later. */
  typeAhead?: boolean
  /** For a moment. The focus stays. */
  readOnly?: boolean
  /** A message or a Stop is on its way to the terminal, or the log is not read yet;
   *  typing goes on. */
  sending: boolean
  placeholder: string
  status: ReactNode
  /** Off for a phone keyboard, where Enter is a new line. */
  enterSends: boolean
  focused: boolean
  /** A new number asks for the focus again. */
  focusAgain?: number
  /** The pane got its focus with no act of the user: leave the keyboard in an input. */
  passive?: boolean
}

export function Composer({
  handle, voice, draft, onDraftChange, images, uploading, items, onSend, onStop, onTab, stopDisabled, disabled, typeAhead, readOnly, sending, placeholder, status, enterSends, focused, focusAgain, passive,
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
    input.style.height = `${input.scrollHeight}px`
  }, [])
  useLayoutEffect(fitHeight, [draft, fitHeight])
  // Another width wraps the draft again. The foot row has that width, and a height that
  // the fit does not change.
  // A layout effect: the observer must end before the input leaves the page.
  useLayoutEffect(() => {
    const observer = new ResizeObserver(fitHeight)
    observer.observe(footRef.current!)
    return () => observer.disconnect()
  }, [fitHeight])

  // A disabled input cannot take the focus, so it is due again when the input is enabled, unless
  // the user has put it somewhere else since.
  const wasFocused = useRef(false)
  useEffect(() => {
    const elsewhere = wasFocused.current && document.activeElement !== document.body
    wasFocused.current = focused
    if (focused && !disabled && !elsewhere && !isTypingEarly() && !(passive && isTyping())) focusInput()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new `focusInput` or `passive` is no reason to take the focus
  }, [focused, disabled, focusAgain])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return
    const composing = isImeKey(e.nativeEvent)
    if (e.key === 'Enter' && e.altKey && !composing) {
      e.preventDefault()
      const { selectionStart, selectionEnd } = e.currentTarget
      setDraftAt(handle, `${draft.slice(0, selectionStart)}\n${draft.slice(selectionEnd)}`, selectionStart + 1)
      return
    }
    if (!composing && (pickerInput.onKeyDown(e) || recallPrompt(e))) return
    if (e.key === 'Tab' && !e.shiftKey && !composing && onTab) {
      e.preventDefault()
      onTab()
      return
    }
    if (e.key === 'Escape' && !composing && !e.repeat && onStop && !stopDisabled && voice.session === null) {
      e.preventDefault()
      onStop()
      return
    }
    if (e.key !== 'Enter' || e.shiftKey || composing || !enterSends) return
    e.preventDefault()
    if (canSend) onSend()
  }

  return (
    <div className="chat-composer relative flex flex-col" data-disabled={(disabled && !typeAhead) || undefined}>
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
        onPaste={e => { if (!disabled && !readOnly) pasteFiles(handle, e) }}
        disabled={disabled && !typeAhead}
        readOnly={readOnly}
        placeholder={placeholder}
        aria-label="Message"
        aria-autocomplete="list"
        aria-controls={picker ? listId : undefined}
        aria-activedescendant={picker ? optionId(listId, picker.active) : undefined}
        className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-ui-xl outline-none"
      />
      <TakeFailure voice={voice} handle={handle} />
      <div ref={footRef} className="shrink-0 flex items-center gap-2 h-10 pl-3 pr-1.5">
        {voice.session !== null
          ? <TakeStatus voice={voice} handle={handle} />
          : <div role="status" className="flex-1 min-w-0 flex items-center gap-1.5 text-ui-md">{status}</div>}
        {onStop && (
          <button type="button" onClick={onStop} disabled={stopDisabled} aria-label="Stop" title="Stop" className="chat-round-button" data-variant="stop">
            <Square size={11} fill="currentColor" aria-hidden="true" />
          </button>
        )}
        <AttachButton handle={handle} disabled={disabled || readOnly === true} onAttached={() => { if (enterSends) focusInput() }} />
        {voice.available && <MicButton voice={voice} handle={handle} />}
        <button type="button" onClick={onSend} disabled={!canSend} aria-label="Send" title="Send" className="chat-round-button" data-variant="send">
          <ArrowUp size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
