// Up in an empty draft brings back the prompts of this session, the newest first. Down
// goes forward, and past the newest the draft is empty again.
import { useEffect, useRef, type KeyboardEvent } from 'react'
import { setDraftAt } from './dictation'
import { withoutImages, type ChatItem } from './transcript'

/** Returns the key handler. True when the key was for the history. */
export function usePromptHistory(handle: string, draft: string, items: ChatItem[]) {
  /** By key, so that a new item in the log does not move it. */
  const recalled = useRef<{ key: string; text: string } | null>(null)
  // Any other text ends the walk, also when the user puts the prompt back later.
  useEffect(() => {
    if (recalled.current?.text !== draft) recalled.current = null
  }, [draft])

  return (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (step === 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false
    // An edited prompt is a draft, and in it the arrows move the caret.
    const { selectionStart, selectionEnd } = e.currentTarget
    const atEnd = selectionStart === draft.length && selectionEnd === draft.length
    const from = draft !== '' && atEnd ? recalled.current : null
    if (draft !== '' && !from) return false

    const prompts = items.flatMap(item => (item.kind === 'user' ? [{ key: item.key, text: withoutImages(item.text) }] : []))
      .filter(prompt => prompt.text !== '')
    const at = from ? prompts.findIndex(prompt => prompt.key === from.key) : prompts.length
    if (at === -1 || (step === 1 && !from)) return false
    let next = at + step
    while (prompts[next] && prompts[next]!.text === from?.text) next += step
    if (next < 0) next = at // The oldest one stays.
    recalled.current = prompts[next] ?? null
    const text = recalled.current?.text ?? ''
    setDraftAt(handle, text, text.length)
    e.preventDefault()
    return true
  }
}
