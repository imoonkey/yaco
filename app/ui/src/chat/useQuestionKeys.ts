import { useEffect, useRef, type RefObject } from 'react'
import { isImeKey } from '../lib/typing'

const TEXT_FIELD = 'textarea, input:not([type="radio"], [type="checkbox"])'

interface QuestionKeys {
  /** From 0. The digits are those of the terminal. */
  onDigit(index: number): void
  onGoOn(): void
}

/** A chat that opens gives the focus to this field, and it cannot send while the agent asks. */
const isEmptyComposer = (at: Element, card: HTMLElement): boolean =>
  at.matches('.chat-composer textarea') && (at as HTMLTextAreaElement).value === '' && at.closest('.chat-view') === card.closest('.chat-view')

/** Only while the card, an empty composer or nothing has the focus: a digit in a field is text. */
export function useQuestionKeys(cardRef: RefObject<HTMLElement | null>, enabled: boolean, keys: QuestionKeys): void {
  const latest = useRef(keys)
  useEffect(() => { latest.current = keys })
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (e: KeyboardEvent) => {
      const at = document.activeElement!
      if (e.defaultPrevented || e.repeat || isImeKey(e) || e.altKey || e.shiftKey) return
      const isEmpty = isEmptyComposer(at, cardRef.current!)
      if (at !== document.body && !isEmpty && !cardRef.current!.contains(at)) return
      const isMod = e.metaKey || e.ctrlKey
      if (e.key === 'Enter' && isMod) latest.current.onGoOn()
      else if (/^[1-9]$/.test(e.key) && !isMod && (isEmpty || !at.matches(TEXT_FIELD))) latest.current.onDigit(Number(e.key) - 1)
      else return
      e.preventDefault()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [cardRef, enabled])
}
