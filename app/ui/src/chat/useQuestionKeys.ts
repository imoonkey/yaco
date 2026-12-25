import { useEffect, useRef, type RefObject } from 'react'

const TEXT_FIELD = 'textarea, input:not([type="radio"], [type="checkbox"])'

interface QuestionKeys {
  /** From 0. The digits are those of the terminal. */
  onDigit(index: number): void
  onGoOn(): void
}

/** Only while the card has the focus, or nothing has it: a digit in a field is text. */
export function useQuestionKeys(cardRef: RefObject<HTMLElement | null>, enabled: boolean, keys: QuestionKeys): void {
  const latest = useRef(keys)
  useEffect(() => { latest.current = keys })
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (e: KeyboardEvent) => {
      const at = document.activeElement!
      if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.shiftKey) return
      if (at !== document.body && !cardRef.current!.contains(at)) return
      const isMod = e.metaKey || e.ctrlKey
      if (e.key === 'Enter' && isMod) latest.current.onGoOn()
      else if (/^[1-9]$/.test(e.key) && !isMod && !at.matches(TEXT_FIELD)) latest.current.onDigit(Number(e.key) - 1)
      else return
      e.preventDefault()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [cardRef, enabled])
}
