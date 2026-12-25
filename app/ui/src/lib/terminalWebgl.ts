import type { Terminal } from '@xterm/xterm'
import { WebglAddon } from '@xterm/addon-webgl'

type TerminalWithCore = Terminal & {
  _core?: {
    coreService?: { decPrivateModes: { cursorBlink?: boolean } }
    _renderService?: {
      _handleIntersectionChange: (entry: { isIntersecting: boolean }) => void
      clear: () => void
      handleBlur: () => void
      handleFocus: () => void
    }
  }
}

export interface TerminalRenderer {
  setShown: (isShown: boolean) => void
  dispose: () => void
}

/** A start that fails halfway leaves its listeners, so the page tries no other one. */
let hasFailed = false

/** Draws an open terminal with WebGL while it is shown. A browser has only some contexts for each
 * page (Chrome 16) and takes the oldest one away, so a hidden terminal gives its context back.
 * Without WebGL, and after a lost context until it is shown again, xterm draws with the DOM. */
export function drawWithWebgl(term: Terminal, fit: () => void): TerminalRenderer {
  const element = term.element!
  const screen = element.querySelector<HTMLElement>('.xterm-screen')!
  const core = (term as TerminalWithCore)._core
  const service = core?._renderService
  let addon: WebglAddon | null = null
  let isShown = false
  let blinks: boolean | undefined

  // The other canvases there are 2D, so they answer null.
  const context = () => [...screen.querySelectorAll('canvas')].map(canvas => canvas.getContext('webgl2')).find(Boolean)
  const loseContext = (gl: ReturnType<typeof context>) => gl?.getExtension('WEBGL_lose_context')?.loseContext()

  const release = () => {
    if (!addon) return
    const gl = context()
    // The addon does not end the timer of its cursor, and a new renderer does not know the focus.
    service?.handleBlur()
    addon.dispose()
    addon = null
    loseContext(gl)
    if (element.contains(document.activeElement)) service?.handleFocus()
  }

  const acquire = () => {
    let next: WebglAddon | undefined
    try {
      next = new WebglAddon()
      term.loadAddon(next)
      addon = next
      blinks = readsBlink()
    } catch {
      hasFailed = true
      next?.dispose()
      loseContext(context())
      // They would be above the text.
      for (const canvas of screen.querySelectorAll('canvas')) canvas.remove()
      return
    }
    // xterm hears only after the next frame that it is on the screen, and that frame would be empty.
    service?._handleIntersectionChange({ isIntersecting: true })
  }

  // The addon itself waits 3 s for the context, with an empty terminal.
  const handleLoss = () => {
    release()
    fit()
  }
  element.addEventListener('webglcontextlost', handleLoss, true)
  // WebGL rounds a cell to whole pixels of the device, so the zoom changes its size. The cells of
  // the DOM depend on the number of columns: a fit there could go on for ever.
  const cells = new ResizeObserver(() => { if (addon) fit() })
  cells.observe(screen)

  // The addon reads only at a clear if the cursor blinks, and a program can change it.
  const readsBlink = () => core?.coreService?.decPrivateModes.cursorBlink ?? term.options.cursorBlink
  const parsed = term.onWriteParsed(() => {
    if (!addon || readsBlink() === blinks) return
    blinks = readsBlink()
    service?.clear()
    term.refresh(0, term.rows - 1)
  })

  return {
    setShown(shown) {
      if (shown === isShown) return
      isShown = shown
      if (!shown) return release()
      if (!hasFailed) acquire()
      fit()
    },
    dispose() {
      cells.disconnect()
      parsed.dispose()
      element.removeEventListener('webglcontextlost', handleLoss, true)
      release()
    },
  }
}
