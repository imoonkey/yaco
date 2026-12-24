// Dictated text for the draft of a session. It goes in at the caret of its composer,
// also when that composer is not on screen: the caret is kept here by session, and
// follows its rename.
import { useEffect, useLayoutEffect, type RefObject, type SyntheticEvent } from 'react'
import { spliceText, type TextSelection } from '../lib/spliceText'
import { chatOwner, getChatSession, updateChatSession, type ChatOwner } from './sessionStore'

interface Field {
  /** The input on screen, if any. */
  input: HTMLTextAreaElement | null
  /** Where the user was in the input, and the text that it had then. */
  selection: (TextSelection & { text: string }) | null
  /** Where the input must put its caret after an insert. */
  placeAt: number | null
  /** An IME composes. A new value would break its candidate, so text waits. */
  composing: boolean
  waiting: string[]
}

const fields = new WeakMap<ChatOwner, Field>()

function fieldOf(owner: ChatOwner): Field {
  let field = fields.get(owner)
  if (!field) fields.set(owner, field = { input: null, selection: null, placeAt: null, composing: false, waiting: [] })
  return field
}

/** The selection in `draft`. Null, for its end, when the user was never in this text. */
const selectionIn = ({ selection }: Field, draft: string): TextSelection | null =>
  (selection?.text === draft ? selection : null)

function placeCaret(field: Field): void {
  const { input, placeAt } = field
  field.placeAt = null
  // On iOS a selection in an input without focus opens the keyboard.
  if (placeAt !== null && input && document.activeElement === input) input.setSelectionRange(placeAt, placeAt)
}

export function dictate(handle: string, text: string): void {
  const field = fieldOf(chatOwner(handle))
  if (field.composing) {
    field.waiting.push(text)
    return
  }
  const before = getChatSession(handle).draft
  const { text: draft, caret } = spliceText(before, selectionIn(field, before), text)
  setDraftAt(handle, draft, caret)
}

/** Replace the draft and put the caret at `caret`. */
export function setDraftAt(handle: string, draft: string, caret: number): void {
  const field = fieldOf(chatOwner(handle))
  const before = getChatSession(handle).draft
  field.selection = { start: caret, end: caret, text: draft }
  field.placeAt = caret
  updateChatSession(handle, () => ({ draft }))
  if (draft === before) placeCaret(field) // The same words over a selection: nothing renders.
}

function endComposition(owner: ChatOwner): void {
  const field = fieldOf(owner)
  field.composing = false
  for (const text of field.waiting.splice(0)) dictate(owner.name, text)
}

/** Connects the input of a composer: props for it, and `focusInput`. */
export function useDictationField(handle: string, inputRef: RefObject<HTMLTextAreaElement | null>, draft: string) {
  useLayoutEffect(() => {
    const field = fieldOf(chatOwner(handle))
    field.input = inputRef.current
    return () => { field.input = null }
  }, [handle, inputRef])
  useLayoutEffect(() => placeCaret(fieldOf(chatOwner(handle))), [handle, draft])

  // An input that goes away while it composes sends no `compositionend`.
  useEffect(() => {
    const owner = chatOwner(handle)
    return () => endComposition(owner)
  }, [handle])

  const track = (e: SyntheticEvent<HTMLTextAreaElement>) => {
    const { selectionStart: start, selectionEnd: end, value: text } = e.currentTarget
    fieldOf(chatOwner(handle)).selection = { start, end, text }
  }
  return {
    track,
    focusInput: () => {
      const input = inputRef.current!
      const { start, end } = selectionIn(fieldOf(chatOwner(handle)), input.value) ?? { start: input.value.length, end: input.value.length }
      input.focus({ preventScroll: true })
      input.setSelectionRange(start, end)
    },
    inputProps: {
      onSelect: track,
      onCompositionStart: () => { fieldOf(chatOwner(handle)).composing = true },
      onCompositionEnd: (e: SyntheticEvent<HTMLTextAreaElement>) => { track(e); endComposition(chatOwner(handle)) },
    },
  }
}
