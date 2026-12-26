import { useEffect, useRef, type RefObject } from 'react'
import { isImeKey } from '../lib/typing'
import { focusComposer } from './dictation'

const CONTROL = 'a, button, summary, input, textarea, select, label, [role="button"], [data-path], [data-copy]'
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'])
const IDLE_KEYS = new Set(['Enter', 'Escape', 'Backspace', 'Delete'])
const LINE_PX = 40
const PAGE_PART = 0.875

/** What a key scrolls in a page, in px. */
function distanceOf({ key, shiftKey, metaKey, ctrlKey, altKey }: KeyboardEvent, { clientHeight, scrollHeight }: Element): number | null {
  if (ctrlKey || altKey) return null
  const page = clientHeight * PAGE_PART
  if (key === ' ' && !metaKey) return shiftKey ? -page : page
  if (shiftKey) return null
  const keys: Record<string, number> = metaKey
    ? { ArrowUp: -scrollHeight, ArrowDown: scrollHeight }
    : { PageUp: -page, PageDown: page, Home: -scrollHeight, End: scrollHeight, ArrowUp: -LINE_PX, ArrowDown: LINE_PX }
  return keys[key] ?? null
}

/** The browser puts the first letter, or the paste, into the input that has the focus after this event. */
function isForMessage(e: KeyboardEvent): boolean {
  if (isImeKey(e) || e.key === 'Process') return true
  if (e.altKey) return false
  if (e.metaKey || e.ctrlKey) return e.key === 'v' && !e.shiftKey && e.metaKey !== e.ctrlKey
  return (e.key.length === 1 && e.key !== ' ') || e.key === 'Dead'
}

/** After a click in the text the composer has the focus, because a browser asks the input method only
 * while an input has it. Until the user types, the keys are still those of a reader. A selection stays:
 * the user can still want to copy it. `asks`: a question of the agent is open, so nothing takes the
 * focus, but one who reads already stays a reader. */
export function useTypingAnywhere(rootRef: RefObject<HTMLElement | null>, handle: string, enabled: boolean, asks: boolean): void {
  const latestAsks = useRef(asks)
  useEffect(() => { latestAsks.current = asks })
  const isInside = useRef(false)
  /** Where the click put the caret in the text, until the user types. */
  const reading = useRef<{ node: Node; offset: number } | null>(null)
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      isInside.current = rootRef.current!.contains(e.target as Node)
      if (reading.current?.node.isConnected && e.shiftKey && isInside.current) {
        // The selection grows from the place of the last click, not from the composer.
        (document.activeElement as HTMLElement).blur()
        getSelection()!.collapse(reading.current.node, reading.current.offset)
      }
      reading.current = null
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    if (!enabled) return () => document.removeEventListener('pointerdown', onPointerDown, true)

    const onClick = (e: MouseEvent) => {
      const at = e.target as Element
      const selection = getSelection()!
      if (latestAsks.current || e.shiftKey || !selection.isCollapsed || !rootRef.current!.contains(at) || !at.closest('.chat-scroller') || at.closest(CONTROL)) return
      reading.current = { node: selection.anchorNode ?? at, offset: selection.anchorOffset }
      focusComposer(handle)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      const root = rootRef.current!
      const at = document.activeElement
      if (e.defaultPrevented || !isInside.current || MODIFIERS.has(e.key)) return
      if (isForMessage(e)) reading.current = null
      else if (reading.current && at!.closest('.chat-composer')) {
        const scroller = root.querySelector('.chat-scroller')!
        const distance = distanceOf(e, scroller)
        if (distance === null && !IDLE_KEYS.has(e.key)) return
        e.preventDefault()
        if (distance !== null) scroller.scrollBy({ top: distance, behavior: e.repeat || Math.abs(distance) === LINE_PX ? 'instant' : 'smooth' })
        return
      }
      if (latestAsks.current || !isForMessage(e) || !getSelection()!.isCollapsed) return
      if (at === document.body || (root.contains(at) && at!.matches('button, a'))) focusComposer(handle)
    }
    document.addEventListener('click', onClick)
    // Before the composer gets the key.
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      reading.current = null
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('click', onClick)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [rootRef, handle, enabled])
}
