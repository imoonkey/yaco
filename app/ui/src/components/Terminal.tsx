import { useRef, useEffect, useLayoutEffect, useCallback, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { isCloseShortcut, isCopyShortcut } from '../lib/shortcuts'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { writeTextToClipboard } from '../lib/clipboard'
import { offerCopy } from '../lib/offerCopy'
import { isTyping } from '../lib/typing'
import { getProviderUi } from '../lib/providerUi'
import { getSkin, subscribeSkin } from '../lib/skin'
import { useIsTouch } from '../hooks/useIsMobile'
import { TerminalKeyBar } from './TerminalKeyBar'
import { TerminalTextDialog } from './TerminalTextDialog'
import type { TerminalKeyBarKey, Modifiers } from './TerminalKeyBar'

function getCssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function parsePx(value: string): number {
  const parsed = parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

// Resolve the provider before metadata arrives so terminal presentation policy
// can lock in from the session name alone.
function inferProvider(provider: string | undefined, sessionName: string): string | undefined {
  if (provider) return provider
  const lower = sessionName.toLowerCase()
  if (lower.includes('codex')) return 'codex'
  if (lower.includes('claude')) return 'claude'
  if (lower.startsWith('shell-')) return 'shell'
  return undefined
}

function buildXtermTheme() {
  return {
    background: getCssVar('--sol-editor-bg'),
    foreground: getCssVar('--sol-editor-fg'),
    cursor: getCssVar('--sol-text'),
    cursorAccent: getCssVar('--sol-editor-bg'),
    selectionBackground: getCssVar('--sol-blue') + '47',
    black: getCssVar('--sol-ansi-black'),
    red: getCssVar('--sol-red'),
    green: getCssVar('--sol-green'),
    yellow: getCssVar('--sol-yellow'),
    blue: getCssVar('--sol-blue'),
    magenta: getCssVar('--sol-magenta'),
    cyan: getCssVar('--sol-cyan'),
    white: getCssVar('--sol-ansi-white'),
    brightBlack: getCssVar('--sol-ansi-bright-black'),
    brightRed: getCssVar('--sol-ansi-bright-red'),
    brightGreen: getCssVar('--sol-ansi-bright-green'),
    brightYellow: getCssVar('--sol-ansi-bright-yellow'),
    brightBlue: getCssVar('--sol-ansi-bright-blue'),
    brightMagenta: getCssVar('--sol-ansi-bright-magenta'),
    brightCyan: getCssVar('--sol-ansi-bright-cyan'),
    brightWhite: getCssVar('--sol-ansi-bright-white'),
  }
}

interface TerminalPalettePayload {
  foreground: string
  background: string
  cursor: string
}

function readTerminalPalette(): TerminalPalettePayload {
  const theme = buildXtermTheme()
  return {
    foreground: theme.foreground,
    background: theme.background,
    cursor: theme.cursor,
  }
}

const ARROW_KEY_SUFFIX: Partial<Record<TerminalKeyBarKey, 'A' | 'B' | 'C' | 'D'>> = {
  'arrow-left': 'D',
  'arrow-down': 'B',
  'arrow-up': 'A',
  'arrow-right': 'C',
}
/** The final letter of an arrow, in normal (`ESC [`) or application (`ESC O`) cursor mode. */
function arrowSuffix(data: string): string | null {
  return data[0] === '\x1b' && /^[[O][ABCD]$/.test(data.slice(1)) ? data[2] : null
}

const WS_RECONNECT_MAX_RETRIES = 5
const WS_RECONNECT_INITIAL_MS = 1000
const WS_RECONNECT_MAX_MS = 15000
const WS_PRESSURE_INITIAL_MS = 5000
const WS_PRESSURE_MAX_MS = 60000
const WS_PRESSURE_CLOSE_CODE = 4002
const HELD_KEY_MS = 2000
/** How long a socket has to answer after the return to the page: some times its first answer,
 *  which includes the attach, between these limits. */
const SOCKET_ANSWER_TIMES = 4
const SOCKET_ANSWER_MIN_MS = 1000
const SOCKET_ANSWER_MAX_MS = 5000
/** The server refuses a larger text paste (`MAX_TERMINAL_TEXT_PASTE_BYTES`). */
const MAX_PASTE_BYTES = 1_000_000
const TERMINAL_SCROLLBACK_ROWS = 0
const FONT_SIZE = 12
/** A font that hangs must not keep the pane empty. */
const FONT_LIMIT_MS = 2000

/** xterm cannot read a CSS variable. */
const monoFont = () => getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace'
const TERMINAL_RIGHT_CLIP_CUSHION_CELLS = 1

type TerminalWithCore = XTerm & {
  _core?: {
    _renderService?: {
      clear?: () => void
      dimensions?: {
        css?: {
          cell?: {
            width: number
            height: number
          }
        }
      }
    }
  }
}

function fitTerminal(term: XTerm): void {
  const element = term.element
  const parent = element?.parentElement
  const core = (term as TerminalWithCore)._core
  const cell = core?._renderService?.dimensions?.css?.cell
  if (!element || !parent || !cell?.width || !cell.height) return

  const style = window.getComputedStyle(element)
  const paddingX = parsePx(style.paddingLeft) + parsePx(style.paddingRight)
  const paddingY = parsePx(style.paddingTop) + parsePx(style.paddingBottom)
  const viewport = element.querySelector<HTMLElement>('.xterm-viewport')
  const nativeScrollbarWidth = viewport ? Math.max(0, viewport.offsetWidth - viewport.clientWidth) : 0
  const xtermScrollbar = element.querySelector<HTMLElement>('.xterm-scrollable-element > .scrollbar.vertical')
  const scrollbarWidth = term.options.scrollback === 0 ? 0 : Math.max(nativeScrollbarWidth, xtermScrollbar?.offsetWidth ?? 0)
  const rightClipCushion = Math.ceil(cell.width * TERMINAL_RIGHT_CLIP_CUSHION_CELLS)
  element.style.setProperty('--yaco-terminal-right-clip-cushion', `${rightClipCushion}px`)
  const availableWidth = parent.clientWidth - paddingX - scrollbarWidth - rightClipCushion
  const cols = Math.max(2, Math.floor(availableWidth / cell.width))
  const rows = Math.max(1, Math.floor((parent.clientHeight - paddingY) / cell.height))
  if (term.cols === cols && term.rows === rows) return

  core?._renderService?.clear?.()
  term.resize(cols, rows)
}

type TerminalInput =
  | { type: 'input' | 'text-paste'; data: string }
  | { type: 'image-paste'; mime: string; base64: string }

interface TerminalProps {
  sessionName: string
  projectName?: string
  provider?: string
  /** False while the pane is mounted but hidden (a group's keep-alive tab, or the
   *  terminal behind a chat). */
  visible?: boolean
  /** Whether becoming visible takes the keyboard focus. `unless-typing` leaves it in an
   *  input outside this terminal. A dialog always keeps it. */
  takesFocus?: boolean | 'unless-typing'
  /** True while this pane has the workspace focus. To get it takes the keyboard focus
   *  too, as `takesFocus` allows. */
  focused?: boolean
  /** The provider does not run yet: input waits, because the login shell before it would read it. */
  holdsInput?: boolean
  onInteract?: () => void
  onFocus?: () => void
  onCloseRequest?: () => void
  onDisconnect?: () => void
  sendText?: string | null
  sendTextKey?: number
  onOpenCompose?: () => void
}

function decodeOsc52Payload(payload: string): string | null {
  try {
    const bytes = Uint8Array.from(window.atob(payload.replace(/\s+/g, '')), char => char.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}

function isOscColorReportQuery(data: string): boolean {
  const parts = data.split(';').map(part => part.trim())
  return parts.length > 0 && parts.every(part => part === '?')
}

function suppressOscColorReportQuery(data: string, provider?: string): boolean {
  if (!isOscColorReportQuery(data)) return false
  return getProviderUi(provider).terminal.suppressOscColorReportQuery
}

/** What xterm answers to a question of tmux, which waits for it only some seconds. */
const isTerminalReply = (data: string) => data[0] === '\x1b' && /^(\[[?>]|[P\]].)/s.test(data.slice(1))
const isMouseReport = (data: string) => data[0] === '\x1b' && /^\[[<M]/.test(data.slice(1))

const NO_MODIFIERS: Modifiers = { ctrl: false, shift: false, meta: false }

function applyModifiers(data: string, mods: Modifiers): string | null {
  if (!mods.ctrl && !mods.shift && !mods.meta) return data
  const arrow = arrowSuffix(data)
  if (arrow) return `\x1b[1;${1 + Number(mods.shift) + 2 * Number(mods.meta) + 4 * Number(mods.ctrl)}${arrow}`
  if (mods.meta && data.length === 1) {
    const key = data.toLowerCase()
    if (key === 'p' || key === 'b') {
      document.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true }))
      return null
    }
    return `\x1b${data}` // Meta sends ESC prefix
  }
  if (mods.ctrl && data.length === 1) {
    const code = data.toUpperCase().charCodeAt(0)
    if (code >= 65 && code <= 90) return String.fromCharCode(code - 64) // Ctrl+A-Z
  }
  if (mods.shift && data === '\t') return '\x1b[Z' // Shift+Tab
  return data
}

function claimFocus(term: XTerm, takesFocus: boolean | 'unless-typing'): void {
  if (document.activeElement?.closest('[role="dialog"]')) return
  if (takesFocus === true || (takesFocus && !isTyping())) term.focus()
}

function buildWsUrl(sessionName: string, cols: number, rows: number, palette: TerminalPalettePayload, projectName?: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = window.location.host
  const params = new URLSearchParams({
    cols: String(cols),
    rows: String(rows),
    fg: palette.foreground,
    bg: palette.background,
    cursor: palette.cursor,
  })
  if (projectName) params.set('project', projectName)
  return `${proto}//${host}/ws/terminal/${encodeURIComponent(sessionName)}?${params.toString()}`
}

export function Terminal({ sessionName, projectName, provider, visible = true, takesFocus = true, focused = false, holdsInput = false, onInteract, onFocus, onCloseRequest, onDisconnect, sendText, sendTextKey, onOpenCompose }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const onInteractRef = useRef(onInteract)
  const onFocusRef = useRef(onFocus)
  const onCloseRequestRef = useRef(onCloseRequest)
  const onDisconnectRef = useRef(onDisconnect)
  // Read inside the long-lived xterm handlers, which are installed once per mount
  // and must not capture a stale `visible`.
  const visibleRef = useRef(visible)
  const takesFocusRef = useRef(takesFocus)
  // Installed by the WebSocket effect so the visible edge can check the connection, or
  // resume one that was deliberately left dropped while this pane was hidden.
  const resumeConnectionRef = useRef<(() => void) | null>(null)
  // Resolve the provider once per render so terminal contrast and OSC suppression
  // share one policy source, including the session-name inference before metadata.
  const resolvedProvider = inferProvider(provider, sessionName)
  const skin = useSyncExternalStore(subscribeSkin, getSkin)
  const providerRef = useRef(resolvedProvider)
  const isTouch = useIsTouch()
  const [containerReady, setContainerReady] = useState(false)
  // Seeded with the key present at mount — the send is a one-shot event for the
  // terminal that was live when it was produced; a remount must not re-paste it.
  const sendTextKeyRef = useRef<number | undefined>(sendTextKey)
  const [modifiers, setModifiers] = useState(NO_MODIFIERS)
  const [copyOpen, setCopyOpen] = useState(false)
  const modifiersRef = useRef(modifiers)
  useEffect(() => { modifiersRef.current = modifiers }, [modifiers])

  useEffect(() => {
    providerRef.current = resolvedProvider
  }, [resolvedProvider])

  // Input that waits until the terminal is attached. A paste waits for as long as the
  // session is shown. Keys wait only for a short time, while a socket connects: after a
  // longer outage the screen is not the one that they were meant for.
  const heldInputRef = useRef<{ input: TerminalInput; at: number }[]>([])
  // The server can still refuse an open socket, and until tmux draws, a key goes to the
  // attach itself. The first output proves the attach.
  const attachedRef = useRef(false)
  const holdsInputRef = useRef(holdsInput)
  const transmit = useCallback((input: TerminalInput) => {
    const ws = wsRef.current
    const alive = ws !== null && ws.readyState <= WebSocket.OPEN
    const isKey = input.type === 'input'
    if (holdsInputRef.current && isKey && isMouseReport(input.data)) return
    const isHeld = holdsInputRef.current && !(isKey && isTerminalReply(input.data))
    if (alive && attachedRef.current && !isHeld) ws.send(JSON.stringify(input))
    else if (alive || input.type !== 'input') heldInputRef.current.push({ input, at: Date.now() })
  }, [])

  /** Send the held input, without the keys that are too old for this screen unless `keepsKeys`. */
  const releaseInput = useCallback((ws: WebSocket, keepsKeys: boolean) => {
    if (holdsInputRef.current) return
    for (const { input, at } of heldInputRef.current.splice(0)) {
      if (input.type !== 'input' || keepsKeys || Date.now() - at < HELD_KEY_MS) ws.send(JSON.stringify(input))
    }
  }, [])
  useEffect(() => {
    holdsInputRef.current = holdsInput
    if (!holdsInput && attachedRef.current && wsRef.current?.readyState === WebSocket.OPEN) releaseInput(wsRef.current, true)
  }, [holdsInput, releaseInput])

  /** The `resize` messages of this socket that the server did not answer yet. */
  const unansweredRef = useRef(0)
  const sendSize = useCallback((ws: WebSocket, { cols, rows }: XTerm, isShownAgain?: true) => {
    unansweredRef.current++
    ws.send(JSON.stringify({ type: 'resize', cols, rows, claim: isShownAgain }))
  }, [])

  const sendInput = useCallback((data: string) => {
    onInteractRef.current?.()
    transmit({ type: 'input', data })
  }, [transmit])

  const pasteText = useCallback((data: string) => {
    onInteractRef.current?.()
    if (new Blob([data]).size > MAX_PASTE_BYTES) {
      offerCopy('Not pasted: the text is larger than 1 MB', data)
      return
    }
    transmit({ type: 'text-paste', data })
  }, [transmit])

  /** Apply the modifiers of the key bar, once: they are off for the next key. */
  const modified = useCallback((data: string) => {
    const out = applyModifiers(data, modifiersRef.current)
    setModifiers(NO_MODIFIERS)
    return out
  }, [])

  const resolveKeyBarInput = useCallback((key: TerminalKeyBarKey, fallback: string) => {
    const suffix = ARROW_KEY_SUFFIX[key]
    let seq = fallback
    if (suffix) {
      const prefix = termRef.current?.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b['
      seq = `${prefix}${suffix}`
    }
    return modified(seq) ?? ''
  }, [modified])

  // External text injection (voice compose send) — no trailing newline
  useEffect(() => {
    if (sendText == null || sendTextKeyRef.current === sendTextKey) return
    sendTextKeyRef.current = sendTextKey
    pasteText(sendText)
    // Focus xterm so user can immediately press Enter to execute
    termRef.current?.focus()
  }, [sendText, sendTextKey, pasteText])

  // A layout effect, before the one that takes the focus: that calls `onFocus` of this render.
  useLayoutEffect(() => {
    onInteractRef.current = onInteract
    onFocusRef.current = onFocus
    onCloseRequestRef.current = onCloseRequest
    onDisconnectRef.current = onDisconnect
  }, [onInteract, onFocus, onCloseRequest, onDisconnect])

  // Wait for container to have real dimensions before initializing xterm.
  // On PWA cold start, flex layout may not have settled yet — opening
  // xterm in a 0-height container breaks its renderer permanently.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    let mounted = true
    let limit: ReturnType<typeof setTimeout> | undefined
    // xterm measures its cells once, so a web font must be there before it opens.
    const start = () => {
      const font = `${FONT_SIZE}px ${monoFont()}`
      if (document.fonts?.check(font) !== false) { setContainerReady(true); return }
      const open = () => { if (mounted) setContainerReady(true) }
      document.fonts.load(font).then(open, open)
      limit = setTimeout(open, FONT_LIMIT_MS)
    }
    const observer = new ResizeObserver(() => {
      if (el.clientHeight > 0) {
        observer.disconnect()
        start()
      }
    })
    if (el.clientHeight > 0) start()
    else observer.observe(el)
    return () => { mounted = false; clearTimeout(limit); observer.disconnect() }
  }, [])

  // --- Effect 1: xterm lifecycle (lives for the component's mount lifetime) ---
  useEffect(() => {
    if (!containerReady || !containerRef.current) return

    const container = containerRef.current

    const initialTheme = buildXtermTheme()
    const term = new XTerm({
      theme: initialTheme,
      fontFamily: monoFont(),
      fontSize: FONT_SIZE,
      lineHeight: 1.4,
      // Workflow attaches to tmux sessions; tmux owns scrollback/history. Keeping
      // browser-side xterm scrollback reserves a permanent ~14px right gutter,
      // which costs 1-2 usable terminal columns in the embedded pane.
      scrollback: TERMINAL_SCROLLBACK_ROWS,
      // Real value is applied by the provider effect below (keeps the xterm
      // instance from being recreated on session switch). 1 = no adjustment.
      minimumContrastRatio: 1,
      cursorBlink: true,
    })
    termRef.current = term

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon())
    term.open(container)
    if (term.element) {
      term.element.classList.add('yaco-terminal-xterm')
      term.element.style.setProperty('--yaco-terminal-right-clip-cushion', '0px')
      term.element.style.boxSizing = 'border-box'
      term.element.style.height = '100%'
      term.element.style.backgroundColor = 'var(--sol-editor-bg)'
      const viewport = term.element.querySelector<HTMLElement>('.xterm-viewport')
      if (viewport) viewport.style.backgroundColor = 'var(--sol-editor-bg)'
    }
    fitAddon.fit()
    fitTerminal(term)
    if (visibleRef.current) claimFocus(term, takesFocusRef.current)

    const fitAnimationFrame = requestAnimationFrame(() => {
      fitTerminal(term)
      term.refresh(0, term.rows - 1)
    })

    // Touch scroll bridge
    let touchY: number | null = null
    const screenEl = term.element?.querySelector('.xterm-screen') ?? term.element

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        touchY = e.touches[0].clientY
        e.stopPropagation()
      }
    }
    const onTouchMove = (e: TouchEvent) => {
      if (touchY === null || e.touches.length !== 1 || !screenEl) return
      const currentY = e.touches[0].clientY
      const deltaY = touchY - currentY
      touchY = currentY
      screenEl.dispatchEvent(new WheelEvent('wheel', {
        deltaY,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        clientX: e.touches[0].clientX,
        clientY: e.touches[0].clientY,
        bubbles: true,
        cancelable: true,
      }))
      e.preventDefault()
      e.stopPropagation()
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (touchY !== null) e.stopPropagation()
      touchY = null
    }

    container.addEventListener('touchstart', onTouchStart, { passive: true })
    container.addEventListener('touchmove', onTouchMove, { passive: false })
    container.addEventListener('touchend', onTouchEnd, { passive: true })
    container.addEventListener('touchcancel', onTouchEnd, { passive: true })

    // Focus moving into the terminal (including the programmatic `term.focus()` on
    // mount / session switch) is FOCUS, not a genuine interaction — route it to
    // onFocus so it never pins a freshly-created preview terminal. Pinning is left
    // to real input (mousedown / keystroke / paste), mirroring the editor's
    // promote-on-edit.
    const handleFocusIn = () => {
      onFocusRef.current?.()
    }
    container.addEventListener('focusin', handleFocusIn)

    const osc52Disposable = term.parser.registerOscHandler(52, (data) => {
      const separatorIndex = data.indexOf(';')
      if (separatorIndex === -1) return false

      const payload = data.slice(separatorIndex + 1)
      if (!payload || payload === '?') return true

      const text = decodeOsc52Payload(payload)
      if (text == null) return true

      void writeTextToClipboard(text).then(copied => {
        if (!copied) offerCopy('The browser blocked a copy from the terminal', text, 'osc52')
      })
      return true
    })

    const oscColorDisposables = [10, 11, 12].map(id =>
      term.parser.registerOscHandler(id, data => suppressOscColorReportQuery(data, providerRef.current))
    )

    term.attachCustomKeyEventHandler((event) => {
      if (event.type === 'keydown') {
        onInteractRef.current?.()
      }

      if (event.type === 'keydown' && onCloseRequestRef.current && isCloseShortcut(event)) {
        event.preventDefault()
        event.stopPropagation()
        onCloseRequestRef.current()
        return false
      }

      if (event.type !== 'keydown' || !term.hasSelection() || !isCopyShortcut(event)) {
        return true
      }

      event.preventDefault()
      event.stopPropagation()
      void writeTextToClipboard(term.getSelection()).then((copied) => {
        if (copied) term.clearSelection()
      })
      return false
    })

    // Raw input — send to current WebSocket via ref
    let imeInputHandled = false
    term.onData((data) => {
      imeInputHandled = true
      const out = modified(data)
      if (out !== null) transmit({ type: 'input', data: out })
    })

    // IME fix: xterm v6 silently drops characters from Chinese/CJK IME input.
    let keyDownHandledByXterm = false
    const handleKeyDown = (e: KeyboardEvent) => {
      keyDownHandledByXterm = e.keyCode !== 229
    }
    const handleUnprocessedInput = (e: Event) => {
      const ie = e as InputEvent
      if (ie.inputType !== 'insertText' || !ie.data) return
      if (keyDownHandledByXterm) {
        keyDownHandledByXterm = false
        return
      }
      imeInputHandled = false
      setTimeout(() => {
        if (!imeInputHandled && visibleRef.current && ie.data) {
          onInteractRef.current?.() // CJK/IME input → pin a previewed terminal
          const out = modified(ie.data)
          if (out !== null) transmit({ type: 'input', data: out })
        }
      }, 0)
    }
    container.addEventListener('keydown', handleKeyDown, { capture: true })
    container.addEventListener('input', handleUnprocessedInput, { capture: true })

    // Image paste: when the clipboard contains an image (e.g. a screenshot
    // pasted into a TUI agent like Claude Code or Codex), forward the bytes
    // to the server so it can mirror them into the desktop's X11 clipboard
    // and trigger the agent's native paste handler. Text paste is left to
    // xterm's default path (which already streams via WS input).
    const handlePaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items
      if (!items) return
      onInteractRef.current?.() // a genuine paste (text or image) → pin a previewed terminal
      for (const item of items) {
        if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
        const file = item.getAsFile()
        if (!file) continue
        event.preventDefault()
        event.stopPropagation()
        file.arrayBuffer().then((buf) => {
          if (!visibleRef.current) return // The user left the pane.
          const u8 = new Uint8Array(buf)
          let binary = ''
          const chunkSize = 0x8000
          for (let i = 0; i < u8.length; i += chunkSize) {
            binary += String.fromCharCode.apply(null, u8.subarray(i, i + chunkSize) as unknown as number[])
          }
          transmit({ type: 'image-paste', mime: file.type || 'image/png', base64: btoa(binary) })
        }).catch((err) => {
          console.warn('[terminal] image paste failed', err)
        })
        return
      }
    }
    container.addEventListener('paste', handlePaste, { capture: true })

    // Resize: send dimensions to current WebSocket via ref — but only while this
    // pane is the visible one. A hidden keep-alive pane keeps refitting locally (so
    // it is correctly sized the moment it is shown), and its tmux client is still
    // attached: pushing its size to the PTY would let a pane nobody is looking at
    // resize the tmux window out from under another device viewing the same session.
    // The visible edge below sends the pane's dimensions once instead.
    term.onResize(() => {
      const ws = wsRef.current
      if (visibleRef.current && ws?.readyState === WebSocket.OPEN) sendSize(ws, term)
    })

    // Refit at most once per animation frame while the container resizes, so
    // the grid tracks splitter drags instead of freezing until the drag pauses.
    let resizeRaf: number | null = null
    const observer = new ResizeObserver(() => {
      if (resizeRaf != null) return
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null
        fitTerminal(term)
      })
    })
    observer.observe(container)

    // Live theme switching
    const themeObserver = new MutationObserver(() => {
      term.options.theme = buildXtermTheme()
      const ws = wsRef.current
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'terminal-theme', ...readTerminalPalette() }))
    })
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-skin'],
    })

    return () => {
      themeObserver.disconnect()
      if (resizeRaf != null) cancelAnimationFrame(resizeRaf)
      cancelAnimationFrame(fitAnimationFrame)
      container.removeEventListener('focusin', handleFocusIn)
      container.removeEventListener('touchstart', onTouchStart)
      container.removeEventListener('touchmove', onTouchMove)
      container.removeEventListener('touchend', onTouchEnd)
      container.removeEventListener('touchcancel', onTouchEnd)
      osc52Disposable.dispose()
      for (const disposable of oscColorDisposables) disposable.dispose()
      container.removeEventListener('keydown', handleKeyDown, { capture: true })
      container.removeEventListener('input', handleUnprocessedInput, { capture: true })
      container.removeEventListener('paste', handlePaste, { capture: true })
      observer.disconnect()
      term.dispose()
      termRef.current = null
    }
  }, [containerReady, transmit, sendSize, modified])

  // --- Effect 2: WebSocket lifecycle with reconnection ---
  useEffect(() => {
    const term = termRef.current
    if (!containerReady || !term) return

    let disposed = false
    let firstConnect = true
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let stableTimer: ReturnType<typeof setTimeout> | null = null
    let answerTimer: ReturnType<typeof setTimeout> | undefined
    let firstAnswerMs: number | null = null
    let failCount = 0
    // Tries that no server answered. They end no session, so they have no limit.
    let outageCount = 0
    let pressureMode = false
    // Set when a socket dropped while this pane was hidden; the visible edge picks
    // it up through `resumeConnectionRef`.
    let reconnectWhenVisible = false

    // Minimum time a connection must stay open before we consider it "stable"
    // and reset failCount.  If the session is dead, tmux outputs an error and
    // exits within milliseconds — the connection never reaches this threshold.
    const STABLE_MS = 5000

    function createWs() {
      // The single place a socket is born, and therefore where the visibility rule
      // belongs: the URL carries THIS pane's cols/rows and the server applies them
      // with `tmux resize-window` as it attaches. A pane that is not on screen must
      // not attach at all — not on a backoff timer that fires after the user
      // switched away, and not on a mount or effect re-run that happens while
      // hidden (a lazily imported Terminal can finish mounting after a tab switch).
      if (!visibleRef.current) { reconnectWhenVisible = true; return }
      const palette = readTerminalPalette()
      const url = buildWsUrl(sessionName, term!.cols, term!.rows, palette, projectName)
      const ws = new WebSocket(url)
      ws.binaryType = 'arraybuffer'
      wsRef.current = ws
      attachedRef.current = false
      unansweredRef.current = 0
      firstAnswerMs = null
      let openedAt = 0
      let opened = false
      let drawn = false

      ws.onopen = () => {
        opened = true
        openedAt = Date.now()
        outageCount = 0
        if (disposed) { ws.close(); return }
        // Hidden while this socket was still CONNECTING: the attach has already
        // sized the tmux window, so detach again immediately rather than hold an
        // off-screen tmux client. The visible edge re-attaches.
        if (!visibleRef.current) { reconnectWhenVisible = true; ws.close(); return }
        if (firstConnect) {
          firstConnect = false
          // Reset terminal state to clear stale content and escape sequences
          // (e.g. mouse tracking left enabled by a prior Claude Code session).
          // \ec = RIS (Reset to Initial State) — clears screen, resets modes.
          // Follow with \e[?25h because xterm.js RIS doesn't reset isCursorHidden.
          term!.write('\x1bc\x1b[?25h')
        }
        sendSize(ws, term!)
        const current = readTerminalPalette()
        if (JSON.stringify(current) !== JSON.stringify(palette)) ws.send(JSON.stringify({ type: 'terminal-theme', ...current }))
        // Reset fail counter once connection is stable
        stableTimer = setTimeout(() => { failCount = 0 }, STABLE_MS)
      }

      ws.onmessage = (event) => {
        if (disposed) return
        // Only the answer to a `resize` is empty. Output and the answer to an earlier `resize`
        // can be from before a sleep, or they can hold the last answer back on a slow link:
        // the wait starts again.
        const isAnswer = event.data === ''
        if (isAnswer && wsRef.current === ws) {
          unansweredRef.current--
          firstAnswerMs ??= Date.now() - openedAt
        }
        const isEarlierAnswer = isAnswer && unansweredRef.current > 0
        const wasAttached = drawn
        if (!isAnswer) drawn = true
        if (answerTimer && wsRef.current === ws) {
          clearTimeout(answerTimer)
          answerTimer = undefined
          if (!isAnswer || isEarlierAnswer) awaitAnswer(ws)
        }
        if (drawn && !isEarlierAnswer && !attachedRef.current && wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
          attachedRef.current = true
          // After a check of this socket the screen is still the one that the keys were meant for.
          releaseInput(ws, wasAttached)
        }
        term!.write(typeof event.data === 'string' ? event.data : new Uint8Array(event.data))
      }

      ws.onerror = () => {
        // onclose handles everything
      }

      ws.onclose = (event) => {
        // A pane that was hidden and shown again can have its next socket already.
        if (disposed || wsRef.current !== ws) return
        if (stableTimer) { clearTimeout(stableTimer); stableTimer = null }
        heldInputRef.current = heldInputRef.current.filter(({ input }) => input.type !== 'input')
        // 4001 = PTY exited (session ended) — detach immediately, no reconnect
        if (event.code === 4001) {
          onDisconnectRef.current?.()
          return
        }
        pressureMode = event.code === WS_PRESSURE_CLOSE_CODE
        scheduleReconnect(opened)
      }
    }

    function scheduleReconnect(answered: boolean) {
      // `createWs` would refuse anyway; stopping here keeps a hidden pane from
      // spending its retry budget (more than 5 drops detach the tab) and from writing
      // "[Reconnecting...]" into a buffer nobody is looking at. The same goes for a
      // page in the background: an outage there must not close its terminals.
      if (!visibleRef.current || document.hidden) { reconnectWhenVisible = true; return }
      const attempt = answered ? ++failCount : ++outageCount
      if (failCount > WS_RECONNECT_MAX_RETRIES) {
        term!.writeln('\r\n\x1b[31m[Disconnected]\x1b[0m')
        onDisconnectRef.current?.()
        return
      }
      if (attempt === 1) {
        const msg = pressureMode
          ? '\r\n\x1b[33m[Server overloaded — retrying...]\x1b[0m'
          : '\r\n\x1b[33m[Reconnecting...]\x1b[0m'
        term!.writeln(msg)
      }
      const base = pressureMode ? WS_PRESSURE_INITIAL_MS : WS_RECONNECT_INITIAL_MS
      const cap = pressureMode ? WS_PRESSURE_MAX_MS : WS_RECONNECT_MAX_MS
      const backoff = Math.min(base * Math.pow(2, attempt - 1), cap) * (0.5 + Math.random())
      const atOnce = answered && attempt === 1 && !pressureMode
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        if (disposed) return
        createWs()
      }, atOnce ? 0 : backoff)
    }

    function awaitAnswer(ws: WebSocket) {
      clearTimeout(answerTimer)
      const limit = Math.min(Math.max(SOCKET_ANSWER_TIMES * (firstAnswerMs ?? Infinity), SOCKET_ANSWER_MIN_MS), SOCKET_ANSWER_MAX_MS)
      answerTimer = setTimeout(() => {
        answerTimer = undefined
        if (document.hidden || wsRef.current !== ws || ws.readyState !== WebSocket.OPEN) return
        ws.close()
        createWs()
      }, limit)
    }

    // The server drops a client that sleeps, and the close can be lost on the way: this
    // socket is then dead but looks open. A live server answers a `resize`. Input waits
    // for a sign of life, so that a paste is not lost.
    function probe(ws: WebSocket) {
      attachedRef.current = false
      sendSize(ws, term!, true)
      awaitAnswer(ws)
    }

    // The page is on screen again, maybe after a sleep.
    const handleVisibility = () => {
      if (document.hidden || disposed || !visibleRef.current) return
      const ws = wsRef.current
      if (ws?.readyState === WebSocket.CONNECTING) return
      if (ws?.readyState === WebSocket.OPEN) {
        probe(ws)
        return
      }
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
      reconnectWhenVisible = false
      failCount = 0
      outageCount = 0
      createWs()
    }
    document.addEventListener('visibilitychange', handleVisibility)

    // Called by the visible edge below: hand over the size that the pane reached while it
    // was hidden, or re-attach a socket that was left dropped.
    resumeConnectionRef.current = () => {
      const ws = wsRef.current
      if (ws?.readyState === WebSocket.OPEN) probe(ws)
      if (disposed || !reconnectWhenVisible) return
      reconnectWhenVisible = false
      createWs()
    }

    createWs()

    return () => {
      disposed = true
      resumeConnectionRef.current = null
      document.removeEventListener('visibilitychange', handleVisibility)
      if (reconnectTimer) clearTimeout(reconnectTimer)
      if (stableTimer) clearTimeout(stableTimer)
      clearTimeout(answerTimer)
      const ws = wsRef.current
      if (ws) {
        ws.onopen = null
        ws.onmessage = null
        ws.onerror = null
        ws.onclose = null
        ws.close()
      }
      wsRef.current = null
      heldInputRef.current = []
    }
  }, [sessionName, containerReady, projectName, sendSize, releaseInput])

  // Becoming the visible pane: take keyboard focus (a keep-alive pane is not
  // remounted on a tab switch, so nothing else would move focus into it), hand the
  // PTY the size this pane reached while it was hidden, and re-attach if its socket
  // dropped meanwhile — all three were suppressed for as long as it was off screen.
  //
  // A LAYOUT effect: `visibleRef` gates handlers that a ResizeObserver notification
  // can reach, and those run after commit — a passive effect would leave a window in
  // which a hidden pane still looks visible.
  useLayoutEffect(() => { takesFocusRef.current = takesFocus }, [takesFocus])
  useLayoutEffect(() => {
    visibleRef.current = visible
    const term = termRef.current
    if (!visible) term?.blur()
    if (!sessionName || !visible || !term) return
    claimFocus(term, takesFocusRef.current)
    resumeConnectionRef.current?.()
  }, [sessionName, visible])
  useLayoutEffect(() => {
    // On a touch screen this would open the keyboard for a tap on the key bar.
    if (!focused || !visibleRef.current || !termRef.current || matchMedia('(pointer: coarse)').matches) return
    claimFocus(termRef.current, takesFocusRef.current)
  }, [focused])

  // The XTerm instance is shared across attached sessions, so re-apply the
  // contrast floor of the provider and the theme whenever one of them changes.
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const terminalPolicy = getProviderUi(resolvedProvider).terminal
    term.options.minimumContrastRatio = Math.max(terminalPolicy.minimumContrastRatio, Number(getCssVar('--sol-ansi-contrast')) || 1)
    term.refresh(0, term.rows - 1)
  }, [resolvedProvider, containerReady, skin])

  return (
    // data-terminal-surface marks the keyboard-owning region (xterm helper
    // textarea + key-bar paste textarea) so useKeyboardViewport only shrinks
    // #root when the terminal — not a normal input — opened the keyboard.
    <div data-terminal-surface className="h-full w-full flex flex-col" style={{ backgroundColor: 'var(--sol-editor-bg)' }}>
      <div
        className="relative flex-1 min-h-0 w-full select-text"
        style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
        onMouseDown={onInteract}
        onFocusCapture={onFocus}
      >
        <div
          ref={containerRef}
          className="absolute inset-0 select-text"
          style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
        />
      </div>
      {isTouch && <TerminalKeyBar sendInput={sendInput} resolveInput={resolveKeyBarInput} modifiers={modifiers} onModifierChange={setModifiers} onOpenCompose={onOpenCompose} onOpenCopy={() => setCopyOpen(true)} />}
      {copyOpen && createPortal(<TerminalTextDialog sessionName={sessionName} onClose={() => setCopyOpen(false)} />, document.body)}
    </div>
  )
}
