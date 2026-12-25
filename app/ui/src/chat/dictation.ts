// The caret is kept by session, so text goes in also when the composer is not on screen.
import { useEffect, useLayoutEffect, type RefObject, type SyntheticEvent } from 'react'
import { spliceText, type TextSelection } from '../lib/spliceText'
import { chatOwner, getChatSession, joinDraft, updateChatSession, type ChatOwner } from './sessionStore'

interface Field {
  input: HTMLTextAreaElement | null
  /** With the text that the input had then. */
  selection: (TextSelection & { text: string }) | null
  placeAt: number | null
  /** An IME composes. A new value would break its candidate, so text waits. */
  composing: boolean
  waiting: ((handle: string) => void)[]
}

const fields = new WeakMap<ChatOwner, Field>()

function fieldOf(owner: ChatOwner): Field {
  let field = fields.get(owner)
  if (!field) fields.set(owner, field = { input: null, selection: null, placeAt: null, composing: false, waiting: [] })
  return field
}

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
    field.waiting.push(handle => dictate(handle, text))
    return
  }
  const before = getChatSession(handle).draft
  const { text: draft, caret } = spliceText(before, selectionIn(field, before), text)
  setDraftAt(handle, draft, caret)
}

/** At the end of the draft: the user can be at work in the text by now. */
export function appendToDraft(handle: string, text: string): void {
  const field = fieldOf(chatOwner(handle))
  if (field.composing) {
    field.waiting.push(handle => appendToDraft(handle, text))
    return
  }
  const before = getChatSession(handle).draft
  const caret = selectionIn(field, before)?.end ?? before.length
  const { text: draft } = spliceText(before, { start: before.length, end: before.length }, text)
  setDraftAt(handle, draft, caret === before.length ? draft.length : caret)
}

/** Above the draft. The user can be at work in it, so the caret stays in its words. */
export function prependToDraft(handle: string, text: string): void {
  const field = fieldOf(chatOwner(handle))
  if (field.composing) {
    field.waiting.push(handle => prependToDraft(handle, text))
    return
  }
  const before = getChatSession(handle).draft
  const caret = selectionIn(field, before)?.end ?? before.length
  const draft = joinDraft(text, before)
  setDraftAt(handle, draft, draft.length - before.length + caret)
}

export function setDraftAt(handle: string, draft: string, caret: number): void {
  const field = fieldOf(chatOwner(handle))
  const before = getChatSession(handle).draft
  field.selection = { start: caret, end: caret, text: draft }
  field.placeAt = caret
  updateChatSession(handle, () => ({ draft }))
  if (draft === before) placeCaret(field) // The same words over a selection: nothing renders.
}

export function focusComposer(handle: string): void {
  const field = fieldOf(chatOwner(handle))
  const { input } = field
  if (!input) return
  const { start, end } = selectionIn(field, input.value) ?? { start: input.value.length, end: input.value.length }
  input.focus({ preventScroll: true })
  input.setSelectionRange(start, end)
}

function endComposition(owner: ChatOwner): void {
  const field = fieldOf(owner)
  field.composing = false
  for (const insert of field.waiting.splice(0)) insert(owner.name)
}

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
    focusInput: () => focusComposer(handle),
    inputProps: {
      onSelect: track,
      onCompositionStart: () => { fieldOf(chatOwner(handle)).composing = true },
      onCompositionEnd: (e: SyntheticEvent<HTMLTextAreaElement>) => { track(e); endComposition(chatOwner(handle)) },
    },
  }
}
