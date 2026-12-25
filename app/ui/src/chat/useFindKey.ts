import { useEffect, useState, type RefObject } from 'react'
import { isDialogOpen } from '../lib/typing'

/** The find of the browser sees only the rows that are drawn. A second Cmd+F is that of the browser. */
export function useFindKey(scrollerRef: RefObject<HTMLElement | null>, enabled: boolean): { isOpen: boolean; close: () => void } {
  const [isOpen, setOpen] = useState(false)
  useEffect(() => {
    if (!enabled) return
    const isMac = navigator.platform.startsWith('Mac')
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || e.shiftKey || e.altKey || (isMac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return
      const at = document.activeElement
      const chat = scrollerRef.current!.closest('.chat-view')
      if (e.defaultPrevented || isDialogOpen() || (at !== document.body && !chat?.contains(at))) return
      const input = chat?.querySelector<HTMLInputElement>('.chat-find input')
      if (input && input === at) return setOpen(false)
      e.preventDefault()
      if (input) input.select()
      else setOpen(true)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [scrollerRef, enabled])
  return { isOpen, close: () => setOpen(false) }
}
