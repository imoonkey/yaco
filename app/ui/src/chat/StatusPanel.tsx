import { useEffect, useRef, type ReactNode } from 'react'

/** Opens above the status bar. `opener` is the button that shows and hides it. */
export function StatusPanel({ label, opener, onClose, children }: { label: string; opener: HTMLElement; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current!.focus()
    const isInside = (target: EventTarget | null) => [ref.current, opener].some(el => el?.contains(target as Node))
    const onPointer = (event: PointerEvent) => { if (!isInside(event.target)) onClose() }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation() // In the composer it stops the agent.
      onClose()
      opener.focus()
    }
    document.addEventListener('pointerdown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [opener, onClose])
  return <div ref={ref} role="dialog" aria-label={label} tabIndex={-1} className="chat-status-panel">{children}</div>
}
