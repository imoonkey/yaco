import { createContext, useContext, useCallback, useState, useEffect, useRef } from 'react'
import type { ReactNode, CSSProperties, RefObject } from 'react'
import { X } from 'lucide-react'
import { isImeKey } from '../lib/typing'
import { useBackLayer } from '../hooks/useBackLayer'

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

const FLOAT_BASE: CSSProperties = {
  backgroundColor: 'var(--sol-float-bg)',
  border: '1px solid var(--sol-border)',
  boxShadow: 'var(--elevation-3)',
}

const ENTER_ANIM = {
  dialog: 'none',
  panel: 'panel-slide-in 200ms cubic-bezier(0.16, 1, 0.3, 1) both',
  sheet: 'panel-slide-up 200ms cubic-bezier(0.16, 1, 0.3, 1) both',
} as const

const EXIT_ANIM = {
  dialog: 'dialog-exit 200ms ease-in both',
  panel: 'panel-slide-out 200ms ease-in both',
  sheet: 'panel-slide-down 200ms ease-in both',
} as const

const shellStack: HTMLDivElement[] = []

const DialogCloseContext = createContext<(() => void) | null>(null)

// eslint-disable-next-line react-refresh/only-export-components
export const useDialogClose = () => useContext(DialogCloseContext)

export function DialogHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="flex items-center justify-between px-4 h-10" style={{ borderBottom: '1px solid var(--sol-tab-bg)' }}>
      <span className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{title}</span>
      <button onClick={onClose} className="w-6 h-6 flex items-center justify-center rounded cursor-pointer" style={{ color: 'var(--sol-text)' }} aria-label="Close">
        <X size={14} />
      </button>
    </div>
  )
}

export function DialogShell({
  onClose,
  children,
  overlay = true,
  overlayBg = 'var(--sol-overlay-bg)',
  overlayClassName = 'z-50 items-center justify-center',
  className = '',
  style,
  animation = 'dialog',
  autoFocusRef,
  dismissOnOverlayClick = true,
  ariaLabelledBy,
}: {
  onClose: () => void
  children: ReactNode
  overlay?: boolean
  overlayBg?: string
  overlayClassName?: string
  className?: string
  style?: CSSProperties
  animation?: 'dialog' | 'panel' | 'sheet'
  autoFocusRef?: RefObject<HTMLElement | null>
  dismissOnOverlayClick?: boolean
  ariaLabelledBy?: string
}) {
  const shellRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<Element | null>(null)

  const [exiting, setExiting] = useState(false)

  const requestClose = useCallback(() => {
    setExiting(true)
  }, [])

  useBackLayer(!exiting, () => (dismissOnOverlayClick ? requestClose() : false))

  const handleAnimationEnd = useCallback(() => {
    if (exiting) onClose()
  }, [exiting, onClose])

  useEffect(() => {
    triggerRef.current = document.activeElement
    autoFocusRef?.current?.focus()
    const el = shellRef.current
    if (el) shellStack.push(el)
    return () => {
      if (el) {
        const idx = shellStack.indexOf(el)
        if (idx !== -1) shellStack.splice(idx, 1)
      }
      if (triggerRef.current instanceof HTMLElement) {
        triggerRef.current.focus()
      }
    }
  }, [autoFocusRef])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const el = shellRef.current
      if (!el) return
      // Only the topmost shell takes the keys.
      if (shellStack.length > 0 && shellStack[shellStack.length - 1] !== el) return

      if (isImeKey(e)) return
      if (e.key === 'Escape') { e.stopImmediatePropagation(); requestClose(); return }

      if (!overlay || e.key !== 'Tab' || e.defaultPrevented) return

      const focusable = el.querySelectorAll<HTMLElement>(FOCUSABLE)
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]

      if (!el.contains(document.activeElement)) {
        e.preventDefault()
        first.focus()
        return
      }
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [requestClose, overlay])

  useEffect(() => {
    if (overlay) return
    const handler = (e: MouseEvent) => {
      if (shellRef.current && !shellRef.current.contains(e.target as Node)) {
        requestClose()
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [overlay, requestClose])

  const cardStyle: CSSProperties = {
    ...FLOAT_BASE,
    animation: exiting ? EXIT_ANIM[animation] : ENTER_ANIM[animation],
    ...style,
  }

  const card = (
    <DialogCloseContext.Provider value={requestClose}>
      <div
        ref={shellRef}
        className={className}
        style={cardStyle}
        onAnimationEnd={handleAnimationEnd}
        onClick={overlay ? (e) => e.stopPropagation() : undefined}
        {...(overlay ? {
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': ariaLabelledBy,
        } : {})}
      >
        {children}
      </div>
    </DialogCloseContext.Provider>
  )

  if (!overlay) return card

  return (
    <div
      className={`fixed inset-0 flex ${overlayClassName}`}
      style={{
        backgroundColor: overlayBg,
        animation: exiting ? 'overlay-exit 200ms ease-in both' : 'overlay-enter 200ms ease-out',
      }}
      onClick={(e) => { if (dismissOnOverlayClick && e.target === e.currentTarget) requestClose() }}
    >
      {card}
    </div>
  )
}
