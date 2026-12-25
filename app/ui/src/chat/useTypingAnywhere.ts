import { useEffect, useRef, type RefObject } from 'react'
import { focusComposer } from './dictation'

/** The browser puts the first letter, or the paste, into the input that has the focus after this event. */
function isForMessage(e: KeyboardEvent): boolean {
  if (e.altKey) return false
  if (e.metaKey || e.ctrlKey) return e.key === 'v' && !e.shiftKey && e.metaKey !== e.ctrlKey
  return (e.key.length === 1 && e.key !== ' ') || e.key === 'Dead'
}

/** After a click in the text no input has the focus, and what the user types would be lost. A
 * selection stays: the user can still want to copy it. */
export function useTypingAnywhere(rootRef: RefObject<HTMLElement | null>, handle: string, enabled: boolean): void {
  const isInside = useRef(false)
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => { isInside.current = rootRef.current!.contains(e.target as Node) }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [rootRef])
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (e: KeyboardEvent) => {
      const root = rootRef.current!
      const at = document.activeElement
      if (e.defaultPrevented || !isInside.current || !isForMessage(e)) return
      if (at !== document.body && !(root.contains(at) && at!.matches('button, a'))) return
      if (!getSelection()!.isCollapsed) return
      focusComposer(handle)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [rootRef, handle, enabled])
}
