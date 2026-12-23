// Dictated text for the draft of a session. It goes in at the caret of its composer,
// also when that composer is not on screen: the caret is kept here by session.
import { useEffect, useLayoutEffect, type RefObject, type SyntheticEvent } from 'react'
import { spliceText, type TextSelection } from '../lib/spliceText'
import { getChatSession, updateChatSession } from './sessionStore'

interface Field {
  /** The input on screen, if any. */
  input: HTMLTextAreaElement | null
  /** Null until the user has been in the input: dictated text then goes to the end. */
  selection: TextSelection | null
  /** Where the input must put its caret after an insert. */
  placeAt: number | null
  /** An IME composes. A new value would break its candidate, so text waits. */
  composing: boolean
  waiting: string[]
}

const fields = new Map<string, Field>()

function fieldOf(handle: string): Field {
  let field = fields.get(handle)
  if (!field) fields.set(handle, field = { input: null, selection: null, placeAt: null, composing: false, waiting: [] })
  return field
}

function placeCaret(field: Field): void {
  const { input, placeAt } = field
  field.placeAt = null
  // On iOS a selection in an input without focus opens the keyboard.
  if (placeAt !== null && input && document.activeElement === input) input.setSelectionRange(placeAt, placeAt)
}

export function dictate(handle: string, text: string): void {
  const field = fieldOf(handle)
  if (field.composing) {
    field.waiting.push(text)
    return
  }
  const { text: draft, caret } = spliceText(getChatSession(handle).draft, field.selection, text)
  setDraftAt(handle, draft, caret)
}

/** Replace the draft and put the caret at `caret`. */
export function setDraftAt(handle: string, draft: string, caret: number): void {
  const field = fieldOf(handle)
  const before = getChatSession(handle).draft
  field.selection = { start: caret, end: caret }
  field.placeAt = caret
  updateChatSession(handle, () => ({ draft }))
  if (draft === before) placeCaret(field) // The same words over a selection: nothing renders.
}

function endComposition(handle: string): void {
  const field = fieldOf(handle)
  field.composing = false
  for (const text of field.waiting.splice(0)) dictate(handle, text)
}

/** Connects the input of a composer: props for it, and `focusInput`. */
export function useDictationField(handle: string, inputRef: RefObject<HTMLTextAreaElement | null>, draft: string) {
  useLayoutEffect(() => {
    const field = fieldOf(handle)
    field.input = inputRef.current
    return () => { field.input = null }
  }, [handle, inputRef])
  useLayoutEffect(() => placeCaret(fieldOf(handle)), [handle, draft])

  // An input that goes away while it composes sends no `compositionend`.
  useEffect(() => () => endComposition(handle), [handle])

  const track = (e: SyntheticEvent<HTMLTextAreaElement>) => {
    const { selectionStart: start, selectionEnd: end } = e.currentTarget
    fieldOf(handle).selection = { start, end }
  }
  return {
    track,
    focusInput: () => {
      const input = inputRef.current!
      const { start, end } = fieldOf(handle).selection ?? { start: input.value.length, end: input.value.length }
      input.focus({ preventScroll: true })
      input.setSelectionRange(start, end)
    },
    inputProps: {
      onSelect: track,
      onCompositionStart: () => { fieldOf(handle).composing = true },
      onCompositionEnd: (e: SyntheticEvent<HTMLTextAreaElement>) => { track(e); endComposition(handle) },
    },
  }
}
