import { useState, useCallback, useRef, useEffect } from 'react'
import type { MenuPosition, ContextMenuHandlers } from './Menu'
import { nativeContextMenuDisabledProps } from './nativeContextMenu'
import { useBackLayer } from '../hooks/useBackLayer'

const LONG_PRESS_MS = 350
const LONG_PRESS_MOVE_TOLERANCE_PX = 10
const TOUCH_MENU_ARM_DELAY_MS = 120

/** Of the one menu that is open: a right click elsewhere sends no `click`. */
let dismissOpen: (() => void) | null = null

export function useContextMenu() {
  const [position, setPosition] = useState<MenuPosition | null>(null)
  const [exiting, setExiting] = useState(false)
  const [armed, setArmed] = useState(true)
  const [focusOnOpen, setFocusOnOpen] = useState(true)
  const lpRef = useRef({ timer: undefined as ReturnType<typeof setTimeout> | undefined, x: 0, y: 0, fired: false })
  const cleanupTouchGuardRef = useRef<(() => void) | null>(null)

  const clearTouchGuard = useCallback(() => {
    cleanupTouchGuardRef.current?.()
    cleanupTouchGuardRef.current = null
  }, [])

  const startTouchOpenGuard = useCallback(() => {
    clearTouchGuard()
    setArmed(false)

    function suppressClick(e: Event) {
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      document.removeEventListener('click', suppressClick, true)
    }
    document.addEventListener('click', suppressClick, true)
    const armTimer = setTimeout(() => {
      setArmed(true)
      clearTouchGuard()
    }, TOUCH_MENU_ARM_DELAY_MS)

    cleanupTouchGuardRef.current = () => {
      clearTimeout(armTimer)
      document.removeEventListener('click', suppressClick, true)
    }
  }, [clearTouchGuard])

  const openAt = useCallback((x: number, y: number) => {
    clearTouchGuard()
    setArmed(true)
    setFocusOnOpen(true)
    setExiting(false)
    setPosition({ x, y })
  }, [clearTouchGuard])

  // The propagation must stop here: the click that opens the menu would reach the dismiss listener
  // on `document` and close it at once.
  const openFromTrigger = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    openAt(rect.left, rect.bottom)
  }, [openAt])

  const close = useCallback(() => {
    clearTouchGuard()
    setExiting(true)
  }, [clearTouchGuard])

  useBackLayer(position !== null && !exiting, close)

  const onExitDone = useCallback(() => {
    setPosition(null)
    setExiting(false)
  }, [])

  const cancelLp = useCallback(() => clearTimeout(lpRef.current.timer), [])

  const bind = useCallback((onOpen?: () => void): ContextMenuHandlers => ({
    ...nativeContextMenuDisabledProps,
    onContextMenu: (e) => {
      e.preventDefault()
      openAt(e.clientX, e.clientY)
      onOpen?.()
    },
    onTouchStart: (e) => {
      cancelLp()
      const t = e.touches[0]
      const timer = setTimeout(() => {
        navigator.vibrate?.(10)
        lpRef.current.fired = true
      }, LONG_PRESS_MS)
      lpRef.current = { timer, x: t.clientX, y: t.clientY, fired: false }
    },
    onTouchMove: (e) => {
      const t = e.touches[0]
      const dx = t.clientX - lpRef.current.x
      const dy = t.clientY - lpRef.current.y
      if (dx * dx + dy * dy > LONG_PRESS_MOVE_TOLERANCE_PX * LONG_PRESS_MOVE_TOLERANCE_PX) {
        lpRef.current.fired = false
        cancelLp()
      }
    },
    onTouchEnd: (e) => {
      if (lpRef.current.fired) {
        e.preventDefault() // suppress click after long-press
        startTouchOpenGuard()
        setFocusOnOpen(false)
        setExiting(false)
        setPosition({ x: lpRef.current.x, y: lpRef.current.y })
        onOpen?.()
        lpRef.current.fired = false
      }
      cancelLp()
    },
    onTouchCancel: () => {
      lpRef.current.fired = false
      cancelLp()
    },
  }), [cancelLp, openAt, startTouchOpenGuard])

  useEffect(() => {
    if (!position) return
    const dismiss = () => setExiting(true)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismiss() }
    dismissOpen?.()
    dismissOpen = dismiss
    document.addEventListener('click', dismiss)
    document.addEventListener('keydown', onKey)
    return () => {
      if (dismissOpen === dismiss) dismissOpen = null
      document.removeEventListener('click', dismiss)
      document.removeEventListener('keydown', onKey)
    }
  }, [position])

  useEffect(() => () => {
    cancelLp()
    clearTouchGuard()
  }, [cancelLp, clearTouchGuard])

  return { position, exiting, armed, focusOnOpen, openFromTrigger, close, onExitDone, bind }
}
