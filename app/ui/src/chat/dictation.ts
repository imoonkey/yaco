// Dictated text for the draft of a session. It goes in at the caret of its composer,
// also when that composer is not on screen: the caret is kept here by session.
import { useEffect, useLayoutEffect, type RefObject, type SyntheticEvent } from 'react'
import { spliceText, type TextSelection } from '../lib/spliceText'
import { getChatSession, updateChatSession } from './sessionStore'

interface Field {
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
  if (!field) fields.set(handle, field = { selection: null, placeAt: null, composing: false, waiting: [] })
  return field
}

export function dictate(handle: string, text: string): void {
  const field = fieldOf(handle)
  if (field.composing) {
    field.waiting.push(text)
    return
  }
  const { text: draft, caret } = spliceText(getChatSession(handle).draft, field.selection, text)
  field.selection = { start: caret, end: caret }
  field.placeAt = caret
  updateChatSession(handle, () => ({ draft }))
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
    const { placeAt } = field
    field.placeAt = null
    // On iOS a selection in an input without focus opens the keyboard.
    if (placeAt !== null && document.activeElement === inputRef.current) {
      inputRef.current!.setSelectionRange(placeAt, placeAt)
    }
  }, [handle, inputRef, draft])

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
