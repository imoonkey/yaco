import { useEffect } from 'react'

/** Only for the terminal: the browser never scrolls the hidden textarea of xterm into view. Other
 * inputs work without it, and a measured height leaves a blank band there. -> See:
 * doc/main/app/ui/mobile.md */

/** A longer touch is a long press, which iOS uses for its own menu. */
const TAP_MS = 500
const ROTATION_MS = 300

// Shared by all callers of the hook: only App.tsx may call it.
let cachedKbHeight: number | null = null
let cachedOrientation: 'portrait' | 'landscape' | null = null

const NON_KB_INPUT_TYPES = new Set([
  'button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'file', 'color', 'hidden', 'image',
])

function isKbInput(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA') return true
  if (tag === 'INPUT') return !NON_KB_INPUT_TYPES.has((el as HTMLInputElement).type)
  if ((el as HTMLElement).isContentEditable) return true
  return false
}

function getOrientation(): 'portrait' | 'landscape' {
  return window.innerWidth > window.innerHeight ? 'landscape' : 'portrait'
}

function isTerminalContext(): boolean {
  return !!document.activeElement?.closest('[data-terminal-surface]')
}

export function useKeyboardViewport(): void {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const root = document.documentElement
    let fullHeight = vv.height
    let isEstimated = false
    let rotation: ReturnType<typeof setTimeout> | undefined

    const isIOSLike =
      matchMedia('(pointer: coarse)').matches &&
      !('virtualKeyboard' in navigator)

    // The limits keep #root inside the page when iOS reports an overscroll.
    const place = (height: number) => {
      const top = Math.max(0, Math.min(vv.pageTop, fullHeight - height))
      root.style.setProperty('--kb-viewport', `${height}px`)
      root.style.setProperty('--kb-top', `${top}px`)
      root.style.setProperty('--kb-safe-bottom', '0px')
    }

    const setEstimate = () => {
      const orientation = getOrientation()
      const estimate =
        cachedKbHeight !== null && cachedOrientation === orientation
          ? cachedKbHeight
          : fullHeight * 0.4

      place(fullHeight - estimate)
      isEstimated = true
    }

    const setReal = (height: number) => {
      place(height)
      isEstimated = false
    }

    const clear = () => {
      root.style.removeProperty('--kb-viewport')
      root.style.removeProperty('--kb-top')
      root.style.removeProperty('--kb-safe-bottom')
      isEstimated = false
    }

    const apply = () => {
      if (rotation !== undefined) return
      if (vv.height > fullHeight) fullHeight = vv.height
      const diff = fullHeight - vv.height
      const terminal = isTerminalContext()
      if (diff > 50 && terminal) {
        setReal(vv.height)
        if (isIOSLike) {
          cachedKbHeight = diff
          cachedOrientation = getOrientation()
        }
      } else if (isEstimated && terminal) {
        // iOS has not updated visualViewport yet. Keep the height, but follow the pan.
        setEstimate()
      } else {
        clear()
      }
    }

    let touchMoved = false
    let touchStartedAt = 0
    let userTouching = false
    let touchedTerminal = false
    let touchCooldown: ReturnType<typeof setTimeout> | null = null

    const handleTouchStart = (e: Event) => {
      touchMoved = false
      touchStartedAt = e.timeStamp
      userTouching = true
      // On an iOS PWA, visualViewport is late for the textarea of xterm only.
      const target = e.target as Element
      touchedTerminal = !!target.closest?.('.xterm')
      if (touchCooldown) clearTimeout(touchCooldown)
    }

    const handleTouchMove = () => {
      touchMoved = true
    }

    /** With `preventScroll`, iOS does not pan the page. A tap in the focused input still places
     * the caret. */
    const focusWithoutPan = (e: Event) => {
      const input = (e.target as Element).closest?.<HTMLTextAreaElement>('[data-terminal-surface] textarea')
      if (!input || input.disabled || input === document.activeElement) return
      if (e.timeStamp - touchStartedAt > TAP_MS) return
      e.preventDefault()
      input.focus({ preventScroll: true })
    }

    const handleTouchEnd = (e: Event) => {
      // The focusin comes after the touchend.
      touchCooldown = setTimeout(() => { userTouching = false }, 500)

      if (!isIOSLike || touchMoved) return
      focusWithoutPan(e)
      if (isEstimated || fullHeight - vv.height > 50) return

      // Wait, so that visualViewport can give the real value first: an estimate before it is a
      // visible jump.
      if (touchedTerminal && isKbInput(document.activeElement)) {
        setTimeout(() => {
          if (isEstimated || fullHeight - vv.height > 50) return
          setEstimate()
        }, 300)
      }
    }

    // Only after a touch: term.focus() in code opens no keyboard.
    const handleFocusIn = (e: FocusEvent) => {
      if (!isIOSLike || !userTouching || !touchedTerminal) return
      if (!isKbInput(e.target as Element)) return
      if (isEstimated || fullHeight - vv.height > 50) return
      setTimeout(() => {
        if (isEstimated || fullHeight - vv.height > 50) return
        setEstimate()
      }, 300)
    }

    const handleFocusOut = () => {
      if (!isIOSLike) return
      setTimeout(() => {
        if (!isKbInput(document.activeElement)) {
          const diff = fullHeight - vv.height
          if (diff <= 50) clear()
        }
      }, 0)
    }

    // The page and the visible area change at different times, so nothing is measured until the
    // turn is over.
    const handleOrientationChange = () => {
      const keyboardOpen = root.style.getPropertyValue('--kb-viewport') !== '' || rotation !== undefined
      cachedKbHeight = null
      cachedOrientation = null
      clearTimeout(rotation)
      rotation = setTimeout(() => {
        rotation = undefined
        // The visible area is without the keyboard; the page on iOS is not.
        fullHeight = keyboardOpen ? Math.max(vv.height, root.clientHeight) : vv.height
        apply()
      }, ROTATION_MS)
      clear()
    }

    vv.addEventListener('resize', apply)
    vv.addEventListener('scroll', apply)
    document.addEventListener('keydown', apply, true)
    document.addEventListener('touchstart', handleTouchStart, true)
    document.addEventListener('touchmove', handleTouchMove, true)
    document.addEventListener('touchend', handleTouchEnd, true)
    document.addEventListener('focusin', handleFocusIn)
    document.addEventListener('focusout', handleFocusOut)
    window.addEventListener('orientationchange', handleOrientationChange)
    const intervalId = setInterval(apply, 200)

    return () => {
      vv.removeEventListener('resize', apply)
      vv.removeEventListener('scroll', apply)
      document.removeEventListener('keydown', apply, true)
      document.removeEventListener('touchstart', handleTouchStart, true)
      document.removeEventListener('touchmove', handleTouchMove, true)
      document.removeEventListener('touchend', handleTouchEnd, true)
      document.removeEventListener('focusin', handleFocusIn)
      document.removeEventListener('focusout', handleFocusOut)
      window.removeEventListener('orientationchange', handleOrientationChange)
      clearInterval(intervalId)
      clearTimeout(rotation)
      if (touchCooldown) clearTimeout(touchCooldown)
      clear()
    }
  }, [])
}
