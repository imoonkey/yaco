import { useEffect } from 'react'

/**
 * Adjusts app height when the virtual keyboard is visible — for the TERMINAL only.
 *
 * Sets --kb-viewport CSS variable on <html> when the keyboard is detected
 * via the Visual Viewport API. #root uses var(--kb-viewport, 100dvh).
 *
 * iOS also pans the page up, by up to the keyboard height, to show the focused
 * field, and it does not undo that when #root shrinks. --kb-top moves #root down
 * by the same distance, so that it fills the visible area. Without it the pan and
 * the shrink add up: a blank band of twice the keyboard height.
 *
 * Scope: only the terminal needs a manual layout shrink. xterm renders into a
 * fixed canvas with an offscreen helper textarea the browser never scrolls into
 * view, so without this its rows + key bar slide under the keyboard. Every other
 * input is handled natively — Android's interactive-widget=resizes-content
 * reshapes dvh, and iOS scrolls the focused field into view — so forcing #root to
 * a JS-measured height there only fights that and leaves a blank band above the
 * keyboard. apply() gates on isTerminalContext() and otherwise clears.
 *
 * iOS standalone PWA: WebKit may delay visualViewport.height updates.
 * Workaround: on user TAP (not scroll), apply cached keyboard height
 * (or 40% estimate). visualViewport then corrects with real value.
 *
 * The pan itself is visible: the title bar goes up and comes back. So a tap on an
 * input of the terminal surface focuses it here, with `preventScroll`, and iOS does
 * not pan. --kb-top is for the pans that still happen.
 *
 * Tap vs scroll detection: estimate deferred to touchend; touchmove
 * cancels it (scrolls don't open keyboards). For gaining-focus case,
 * focusin handler applies estimate only after a recent touch (avoids
 * false triggers from programmatic term.focus() on mount).
 *
 * Also sets --kb-safe-bottom to 0px when keyboard is open, overriding
 * env(safe-area-inset-bottom) on TerminalKeyBar to eliminate the gap
 * between content and keyboard.
 */

// Module-level cache — persists across focusin/focusout cycles within session.
// Safe because the hook is called exactly once in App.tsx.
/** A longer touch is a long press, which iOS uses for its own menu. */
const TAP_MS = 500
const ROTATION_MS = 300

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

// True when the focused element is inside the terminal surface (xterm helper
// textarea or key-bar paste textarea), i.e. the terminal opened the keyboard.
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

    // Fill the visible area. The limits keep #root inside the page when iOS
    // reports an overscroll.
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
        // Keep the height — iOS hasn't updated visualViewport yet — but follow the pan.
        setEstimate()
      } else {
        // Keyboard closed, or a non-terminal input owns it — let the browser
        // handle the layout natively (no #root override).
        clear()
      }
    }

    // --- iOS tap detection ---
    // touchstart/touchmove/touchend distinguish taps from scrolls.
    // focusin catches gaining-focus case (only after a recent touch).
    let touchMoved = false
    let touchStartedAt = 0
    let userTouching = false
    let touchedTerminal = false // Was the touch inside a keyboard-triggering area?
    let touchCooldown: ReturnType<typeof setTimeout> | null = null

    const handleTouchStart = (e: Event) => {
      touchMoved = false
      touchStartedAt = e.timeStamp
      userTouching = true
      // Estimate is an xterm-only workaround (its hidden textarea delays the
      // Visual Viewport on iOS PWA). Other inputs (e.g. the CodeMirror editor)
      // update it reliably, so they use the exact value via apply().
      const target = e.target as Element
      touchedTerminal = !!target.closest?.('.xterm')
      if (touchCooldown) clearTimeout(touchCooldown)
    }

    const handleTouchMove = () => {
      touchMoved = true
    }

    /** Take over the focus of a tap, so that iOS does not pan the page. The caret
     *  goes where it was last; a tap in the focused input places it as usual. */
    const focusWithoutPan = (e: Event) => {
      const input = (e.target as Element).closest?.<HTMLTextAreaElement>('[data-terminal-surface] textarea')
      if (!input || input.disabled || input === document.activeElement) return
      if (e.timeStamp - touchStartedAt > TAP_MS) return
      e.preventDefault()
      input.focus({ preventScroll: true })
    }

    const handleTouchEnd = (e: Event) => {
      // Keep userTouching=true briefly for the focusin that follows
      touchCooldown = setTimeout(() => { userTouching = false }, 500)

      if (!isIOSLike || touchMoved) return
      focusWithoutPan(e)
      if (isEstimated || fullHeight - vv.height > 50) return

      // Tap on already-focused keyboard input (tmux attach case).
      // Delay estimate so visualViewport can update first — if it does,
      // apply() sets the real value and the estimate is skipped (no jitter).
      if (touchedTerminal && isKbInput(document.activeElement)) {
        setTimeout(() => {
          if (isEstimated || fullHeight - vv.height > 50) return
          setEstimate()
        }, 300)
      }
    }

    // Gaining-focus case: element wasn't focused, user tapped it.
    // Only fire after a recent touch to skip programmatic term.focus().
    const handleFocusIn = (e: FocusEvent) => {
      if (!isIOSLike || !userTouching || !touchedTerminal) return
      if (!isKbInput(e.target as Element)) return
      if (isEstimated || fullHeight - vv.height > 50) return
      // Delay so visualViewport can update first (avoids estimate→real jitter)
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

    // The page and the visible area change at different times, so nothing is measured
    // until the turn is over.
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
