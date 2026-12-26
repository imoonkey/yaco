import { useRef, useEffect, useLayoutEffect, useCallback, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { createPortal } from 'react-dom'
import { isCloseShortcut, isCopyShortcut } from '../lib/shortcuts'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { writeTextToClipboard } from '../lib/clipboard'
import { offerCopy } from '../lib/offerCopy'
import { isTypingEarly, onTypingGiven, takeTyping } from '../lib/earlyTyping'
import { takeRequest } from '../lib/takeRequest'
import { drawWithWebgl, type TerminalRenderer } from '../lib/terminalWebgl'
import { CJK_MARKS } from '../lib/cjk'
import { isTyping } from '../lib/typing'
import { getProviderUi } from '../lib/providerUi'
import { getSkin, subscribeSkin } from '../lib/skin'
import { useIsTouch } from '../hooks/useIsMobile'
import { TerminalKeyBar } from './TerminalKeyBar'
import { TerminalTextDialog } from './TerminalTextDialog'
import type { TerminalKeyBarKey, Modifiers } from './TerminalKeyBar'
import type { StartInput } from '../types'

function getCssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

function parsePx(value: string): number {
  const parsed = parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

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
/** Input of a start that is given back ends with a pause: the rest of a sentence is no answer to a dialog. */
const TYPING_PAUSE_MS = 1000
const TYPING_LIMIT_MS = 5000
/** How long a socket has to answer after the return to the page: some times its first answer,
 * which includes the attach, between these limits. */
const SOCKET_ANSWER_TIMES = 4
/** The one of the addon, and it also ends at a CJK mark. */
const TERMINAL_URL = new RegExp(`(https?|HTTPS?)://[^\\s"'!*(){}|\\\\^<>\`${CJK_MARKS}]*[^\\s"':,.!?{}|\\\\^~[\\]\`()<>${CJK_MARKS}]`)
const SOCKET_ANSWER_MIN_MS = 1000
const SOCKET_ANSWER_MAX_MS = 5000
/** The server refuses a larger text paste (`MAX_TERMINAL_TEXT_PASTE_BYTES`). */
const MAX_PASTE_BYTES = 1_000_000
const TERMINAL_SCROLLBACK_ROWS = 0
const FONT_SIZE = 12
/** A font that hangs must not keep the pane empty. */
const FONT_LIMIT_MS = 2000

const monoFont = () => getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace'
const TERMINAL_RIGHT_CLIP_CUSHION_CELLS = 1

type TerminalWithCore = XTerm & {
  _core?: {
    _bufferService?: { buffer: { lines: { length: number; get: (y: number) => { resize: (cols: number) => void } | undefined } } }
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
  const isNarrower = cols < term.cols
  term.resize(cols, rows)
  // In the alternate screen xterm keeps the cells after the last column, and the cushion shows them.
  const lines = isNarrower ? core?._bufferService?.buffer.lines : undefined
  for (let y = 0; lines && y < lines.length; y++) lines.get(y)?.resize(cols)
}

type TerminalInput =
  | { type: 'input' | 'text-paste'; data: string }
  | { type: 'image-paste'; mime: string; base64: string }

interface TerminalProps {
  sessionName: string
  projectName?: string
  provider?: string
  visible?: boolean
  takesFocus?: boolean | 'unless-typing'
  focused?: boolean
  /** Set until the provider takes input: before it, the login shell or a dialog would read it. */
  startInput?: StartInput
  onInteract?: () => void
  onFocus?: () => void
  onCloseRequest?: () => void
  onDisconnect?: () => void
  /** The session draws in this terminal, also again after a disconnect. */
  onAttach?: () => void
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
const FOCUS_REPORTS = ['\x1b[I', '\x1b[O']
const isTyped = (data: string) => !isTerminalReply(data) && !isMouseReport(data) && !FOCUS_REPORTS.includes(data)

/** What the user typed, without the keys that are no text. */
function typedText(inputs: TerminalInput[]): string {
  let text = inputs.map(input => input.type === 'image-paste' ? '' : input.data).join('')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b(\[[\d;?<>]*[A-Za-z~]|O?.)/gs, '').replaceAll('\r', '\n')
  while (/[^\x7f]\x7f/u.test(text)) text = text.replace(/[^\x7f]\x7f/gu, '')
  return text.replace(/[^\P{Cc}\n\t]/gu, '').trim()
}

function returnInput(inputs: TerminalInput[]): void {
  const text = typedText(inputs)
  if (text) offerCopy('Not sent: the agent did not take input yet', text)
  if (inputs.some(({ type }) => type === 'image-paste')) toast('Image not sent: the agent did not take input yet')
}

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
    return `\x1b${data}`
  }
  if (mods.ctrl && data.length === 1) {
    const code = data.toUpperCase().charCodeAt(0)
    if (code >= 65 && code <= 90) return String.fromCharCode(code - 64)
  }
  if (mods.shift && data === '\t') return '\x1b[Z'
  return data
}

function claimFocus(term: XTerm, takesFocus: boolean | 'unless-typing'): void {
  if (document.activeElement?.closest('[role="dialog"], [role="menu"]:not([data-exiting])')) return
  if (isTypingEarly()) return
  if (takesFocus === true || (takesFocus && !isTyping())) term.focus()
}

/** The server sends output as text, and only a report as bytes. */
function showReport(data: ArrayBuffer): void {
  const { type, reason } = JSON.parse(new TextDecoder().decode(data)) as { type: string; reason: string }
  if (type === 'image-paste-failed') toast.error('The image was not pasted', { description: reason, duration: 10_000 })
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

export function Terminal({ sessionName, projectName, provider, visible = true, takesFocus = true, focused = false, startInput, onInteract, onFocus, onCloseRequest, onDisconnect, onAttach, sendText, sendTextKey, onOpenCompose }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<XTerm | null>(null)
  const rendererRef = useRef<TerminalRenderer | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const onInteractRef = useRef(onInteract)
  const onFocusRef = useRef(onFocus)
  const onCloseRequestRef = useRef(onCloseRequest)
  const onDisconnectRef = useRef(onDisconnect)
  const onAttachRef = useRef(onAttach)
  const visibleRef = useRef(visible)
  const takesFocusRef = useRef(takesFocus)
  const shownSessionRef = useRef(sessionName)
  const resumeConnectionRef = useRef<(() => void) | null>(null)
  const resolvedProvider = inferProvider(provider, sessionName)
  const skin = useSyncExternalStore(subscribeSkin, getSkin)
  const providerRef = useRef(resolvedProvider)
  const isTouch = useIsTouch()
  const [containerReady, setContainerReady] = useState(false)
  const [modifiers, setModifiers] = useState(NO_MODIFIERS)
  const [copyOpen, setCopyOpen] = useState(false)
  const modifiersRef = useRef(modifiers)
  useEffect(() => { modifiersRef.current = modifiers }, [modifiers])

  useEffect(() => {
    providerRef.current = resolvedProvider
  }, [resolvedProvider])

  // Input that waits for the attach. A paste waits as long as the session is shown; keys only a
  // short time, because after a longer outage the screen is not the one that they were meant for.
  // Input of a start has no age (`Infinity`): it is sent, or given back.
  const heldInputRef = useRef<{ input: TerminalInput; at: number }[]>([])
  const holdsInputRef = useRef(startInput === 'held')
  const earlyInputRef = useRef<{ input: TerminalInput; afterDraft?: true } | null>(null)
  const [composed, setComposed] = useState(0)
  const takeOver = useCallback((term: XTerm) => {
    const hadFocus = isTypingEarly()
    const typed = takeTyping(shownSessionRef.current, () => setComposed(n => n + 1))
    if (typed?.afterDraft) earlyInputRef.current = { input: { type: 'text-paste', data: typed.text.replace(/\n+$/, '') }, afterDraft: true }
    else if (typed) earlyInputRef.current = { input: typed.isPaste ? { type: 'text-paste', data: typed.text } : { type: 'input', data: typed.text.replaceAll('\n', '\r') } }
    claimFocus(term, hadFocus || takesFocusRef.current)
  }, [])
  useEffect(() => onTypingGiven(sessionName, () => setComposed(n => n + 1)), [sessionName])
  const typingRef = useRef<{ timer: ReturnType<typeof setTimeout>; until: number } | null>(null)
  // The server can still refuse an open socket, and until tmux draws, a key goes to the
  // attach itself. The first output proves the attach.
  const attachedRef = useRef(false)
  const awaitPause = useCallback(() => {
    clearTimeout(typingRef.current?.timer)
    const until = typingRef.current?.until ?? Date.now() + TYPING_LIMIT_MS
    typingRef.current = { until, timer: setTimeout(() => {
      typingRef.current = null
      holdsInputRef.current = false
      returnInput(heldInputRef.current.splice(0).map(({ input }) => input))
    }, Math.min(TYPING_PAUSE_MS, until - Date.now())) }
  }, [])
  const transmit = useCallback((input: TerminalInput) => {
    const ws = wsRef.current
    const alive = ws !== null && ws.readyState <= WebSocket.OPEN
    const isKey = input.type === 'input'
    if (holdsInputRef.current && isKey && isMouseReport(input.data)) return
    const isHeld = holdsInputRef.current && !(isKey && isTerminalReply(input.data))
    if (alive && attachedRef.current && !isHeld) ws.send(JSON.stringify(input))
    else if (alive || !isKey || isHeld) heldInputRef.current.push({ input, at: isHeld ? Infinity : Date.now() })
    if (isHeld && typingRef.current) awaitPause()
  }, [awaitPause])

  /** Send the held input, without the keys that are too old for this screen unless `keepsKeys`. */
  const releaseInput = useCallback((ws: WebSocket, keepsKeys: boolean) => {
    if (holdsInputRef.current) return
    for (const { input, at } of heldInputRef.current.splice(0)) {
      if (input.type !== 'input' || keepsKeys || Date.now() - at < HELD_KEY_MS) ws.send(JSON.stringify(input))
    }
  }, [])
  useEffect(() => {
    if (startInput === 'returned' && heldInputRef.current.length > 0) awaitPause()
    if (typingRef.current) return
    holdsInputRef.current = startInput === 'held'
    if (!holdsInputRef.current && attachedRef.current && wsRef.current?.readyState === WebSocket.OPEN) releaseInput(wsRef.current, true)
  }, [startInput, releaseInput, awaitPause])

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

  useEffect(() => {
    if (sendText == null || !takeRequest(sendTextKey)) return
    pasteText(sendText)
    termRef.current?.focus()
  }, [sendText, sendTextKey, pasteText])

  // A layout effect, before the one that takes the focus: that calls `onFocus` of this render.
  useLayoutEffect(() => {
    onInteractRef.current = onInteract
    onFocusRef.current = onFocus
    onCloseRequestRef.current = onCloseRequest
    onDisconnectRef.current = onDisconnect
    onAttachRef.current = onAttach
  }, [onInteract, onFocus, onCloseRequest, onDisconnect, onAttach])

  // On a PWA cold start the layout may not have settled: xterm opened in a container without height
  // stays broken.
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

  useEffect(() => {
    if (!containerReady || !containerRef.current) return

    const container = containerRef.current

    const initialTheme = buildXtermTheme()
    const term = new XTerm({
      theme: initialTheme,
      fontFamily: monoFont(),
      fontSize: FONT_SIZE,
      lineHeight: 1.4,
      // tmux owns the scrollback; one of xterm would reserve a gutter of 1 to 2 columns.
      scrollback: TERMINAL_SCROLLBACK_ROWS,
      minimumContrastRatio: 1,
      cursorBlink: true,
    })
    termRef.current = term

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon(undefined, { urlRegex: TERMINAL_URL }))
    term.open(container)
    if (term.element) {
      // WebGL leaves no text in the page: the e2e tests read the buffer.
      Object.assign(term.element, { terminal: term })
      term.element.classList.add('yaco-terminal-xterm')
      term.element.style.setProperty('--yaco-terminal-right-clip-cushion', '0px')
      term.element.style.boxSizing = 'border-box'
      term.element.style.height = '100%'
      term.element.style.backgroundColor = 'var(--sol-editor-bg)'
      const viewport = term.element.querySelector<HTMLElement>('.xterm-viewport')
      if (viewport) viewport.style.backgroundColor = 'var(--sol-editor-bg)'
    }
    // A phone keeps the DOM: it has less memory, and takes the contexts of a page that sleeps.
    const renderer = matchMedia('(pointer: coarse)').matches ? null : drawWithWebgl(term, () => fitTerminal(term))
    rendererRef.current = renderer
    renderer?.setShown(visibleRef.current)
    fitAddon.fit()
    fitTerminal(term)
    if (visibleRef.current) takeOver(term)

    const fitAnimationFrame = requestAnimationFrame(() => {
      fitTerminal(term)
      term.refresh(0, term.rows - 1)
    })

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

    // The programmatic `term.focus()` comes here too, so it must not count as an interaction, which
    // pins a preview terminal.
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
      // A modifier alone can be the start of a key of the page.
      if (event.type === 'keydown' && !['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) {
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

    let imeInputHandled = false
    term.onData((data) => {
      imeInputHandled = true
      const out = isTyped(data) ? modified(data) : data
      if (out !== null) transmit({ type: 'input', data: out })
    })

    // xterm v6 silently drops characters of a CJK IME.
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
          onInteractRef.current?.()
          const out = modified(ie.data)
          if (out !== null) transmit({ type: 'input', data: out })
        }
      }, 0)
    }
    container.addEventListener('keydown', handleKeyDown, { capture: true })
    container.addEventListener('input', handleUnprocessedInput, { capture: true })

    // An image goes to the server, which puts it on the clipboard of the desktop for the agent.
    // xterm pastes text itself.
    const handlePaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items
      if (!items) return
      onInteractRef.current?.()
      // Cells and rich text also bring a picture of themselves.
      const hasText = (type: string) => [...items].some(item => item.kind === 'string' && item.type === type)
      if (hasText('text/plain') && hasText('text/html')) return
      for (const item of items) {
        if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
        const file = item.getAsFile()
        if (!file) continue
        event.preventDefault()
        event.stopPropagation()
        file.arrayBuffer().then((buf) => {
          if (!visibleRef.current) return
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

    // A hidden pane refits only locally: its size sent to tmux would resize the window under
    // another device that shows the same session.
    term.onResize(() => {
      const ws = wsRef.current
      if (visibleRef.current && ws?.readyState === WebSocket.OPEN) sendSize(ws, term)
    })

    let resizeRaf: number | null = null
    const observer = new ResizeObserver(() => {
      if (resizeRaf != null) return
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null
        fitTerminal(term)
      })
    })
    observer.observe(container)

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
      renderer?.dispose()
      rendererRef.current = null
      term.dispose()
      termRef.current = null
    }
  }, [containerReady, transmit, sendSize, modified, takeOver])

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
    let reconnectWhenVisible = false

    // A dead session closes its socket within milliseconds, so only a connection of this age resets
    // `failCount`.
    const STABLE_MS = 5000

    function createWs() {
      // The attach resizes the tmux window to this pane, so a pane that is not on screen must not
      // attach: no backoff timer, late mount or effect re-run may pass here.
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
        // Hidden while the socket was connecting: the attach has already sized the tmux window, so
        // detach at once.
        if (!visibleRef.current) { reconnectWhenVisible = true; ws.close(); return }
        if (firstConnect) {
          firstConnect = false
          // RIS clears old content and modes, such as mouse tracking of an earlier program.
          // `\e[?25h` follows because the RIS of xterm.js does not reset isCursorHidden.
          term!.write('\x1bc\x1b[?25h')
        }
        sendSize(ws, term!)
        const current = readTerminalPalette()
        if (JSON.stringify(current) !== JSON.stringify(palette)) ws.send(JSON.stringify({ type: 'terminal-theme', ...current }))
        stableTimer = setTimeout(() => { failCount = 0 }, STABLE_MS)
      }

      ws.onmessage = (event) => {
        if (disposed) return
        if (typeof event.data !== 'string') { showReport(event.data); return }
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
          onAttachRef.current?.()
          // After a check of this socket the screen is still the one that the keys were meant for.
          releaseInput(ws, wasAttached)
        }
        term!.write(event.data)
      }

      ws.onerror = () => {
        // onclose handles everything
      }

      ws.onclose = (event) => {
        // A pane that was hidden and shown again can have its next socket already.
        if (disposed || wsRef.current !== ws) return
        if (stableTimer) { clearTimeout(stableTimer); stableTimer = null }
        heldInputRef.current = heldInputRef.current.filter(({ input, at }) => input.type !== 'input' || at === Infinity)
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
      // A hidden pane or page must not use up its retries: more than 5 drops detach the tab.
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
      if (typingRef.current) {
        clearTimeout(typingRef.current.timer)
        typingRef.current = null
        holdsInputRef.current = false
      }
      returnInput(heldInputRef.current.splice(0).filter(({ at }) => at === Infinity).map(({ input }) => input))
    }
  }, [sessionName, containerReady, projectName, sendSize, releaseInput])

  // After the effects above: in a pane that is used again, they end the session before it.
  useEffect(() => {
    if (!earlyInputRef.current) return
    const { input, afterDraft } = earlyInputRef.current
    earlyInputRef.current = null
    if (afterDraft) return transmit(input)
    // When the hold is over, a dialog can be open, and an Enter would answer it.
    if (holdsInputRef.current || providerRef.current === 'shell') heldInputRef.current.push({ input, at: Infinity })
    else returnInput([input])
  })

  // A layout effect: a ResizeObserver can run after the commit, and before a passive effect a
  // hidden pane would still look visible to its handler.
  useLayoutEffect(() => { takesFocusRef.current = takesFocus }, [takesFocus])
  useLayoutEffect(() => {
    visibleRef.current = visible
    const term = termRef.current
    rendererRef.current?.setShown(visible)
    if (!visible) {
      term?.blur()
      if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify({ type: 'hidden' }))
    }
    const isOther = shownSessionRef.current !== sessionName
    shownSessionRef.current = sessionName
    if (!sessionName || !visible || !term) return
    // The session before it ended, and the next key of the user was for that one.
    if (isOther && takesFocusRef.current !== true) term.blur()
    else takeOver(term)
    resumeConnectionRef.current?.()
  }, [sessionName, visible, takeOver])
  useLayoutEffect(() => {
    // On a touch screen this would open the keyboard for a tap on the key bar.
    if (!focused || !visibleRef.current || !termRef.current || matchMedia('(pointer: coarse)').matches) return
    takeOver(termRef.current)
  }, [focused, takeOver])
  useLayoutEffect(() => {
    if (composed > 0 && visibleRef.current && termRef.current) takeOver(termRef.current)
  }, [composed, takeOver])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const terminalPolicy = getProviderUi(resolvedProvider).terminal
    term.options.minimumContrastRatio = Math.max(terminalPolicy.minimumContrastRatio, Number(getCssVar('--sol-ansi-contrast')) || 1)
    term.refresh(0, term.rows - 1)
  }, [resolvedProvider, containerReady, skin])

  return (
    // useKeyboardViewport shrinks #root only when the keyboard opens for an input inside this mark.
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
