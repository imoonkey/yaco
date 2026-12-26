// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

// Shared spy across all fake XTerm instances. Must be declared before the
// vi.mock factory uses it (vi.mock is hoisted, so reference inside factory
// is fine as long as the binding exists at call time — vitest allows this).
const { toastSpy, toastError, writeTextToClipboard } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSpy: vi.fn<(message: string, options: { action: { onClick: () => void } }) => void>(),
  writeTextToClipboard: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: Object.assign(toastSpy, { error: toastError }) }))
vi.mock('../../lib/clipboard', () => ({ writeTextToClipboard }))
const focusSpy = vi.fn()
const blurSpy = vi.fn()
const resizeSpy = vi.fn()
const clearSpy = vi.fn()
const writeSpy = vi.fn()
type OscHandler = (data: string) => boolean | Promise<boolean>
const oscHandlers = new Map<number, OscHandler[]>()
const wsSends: string[] = []
const wsUrls: string[] = []
let lastTermOptions: Record<string, unknown> = {}
/** Every fake socket built, so a test can drive a drop the way the network would. */
const wsInstances: { readyState: number; onopen: ((e: Event) => void) | null; onmessage: ((e: MessageEvent) => void) | null; onclose: ((e: CloseEvent) => void) | null }[] = []
const dataHandlers: ((data: string) => void)[] = []
/** xterm resize listeners, so a test can fire one the way a refit would. */
const resizeHandlers: ((size: { cols: number; rows: number }) => void)[] = []

vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

vi.mock('@xterm/xterm', () => {
  class FakeXTerm {
    element: HTMLDivElement
    cols = 80
    rows = 24
    _core = {
      _renderService: {
        clear: clearSpy,
        _handleIntersectionChange: () => undefined,
        handleBlur: () => undefined,
        handleFocus: () => undefined,
        dimensions: {
          css: {
            cell: { width: 10, height: 20 },
          },
        },
      },
    }
    parser = {
      registerOscHandler: (id: number, handler: OscHandler) => {
        const handlers = oscHandlers.get(id) ?? []
        handlers.push(handler)
        oscHandlers.set(id, handlers)
        return {
          dispose: () => {
            const current = oscHandlers.get(id)
            if (!current) return
            const index = current.indexOf(handler)
            if (index !== -1) current.splice(index, 1)
          },
        }
      },
    }
    options: Record<string, unknown>
    focus = focusSpy
    blur = blurSpy
    modes = { applicationCursorKeysMode: true }
    constructor(options: Record<string, unknown> = {}) {
      this.options = { ...options }
      lastTermOptions = this.options
      this.element = document.createElement('div')
      const screen = document.createElement('div')
      screen.className = 'xterm-screen'
      Object.defineProperty(screen, 'clientWidth', {
        configurable: true,
        get: () => 786,
      })
      const viewport = document.createElement('div')
      viewport.className = 'xterm-viewport'
      const scrollable = document.createElement('div')
      scrollable.className = 'xterm-scrollable-element'
      const scrollbar = document.createElement('div')
      scrollbar.className = 'scrollbar vertical'
      scrollable.appendChild(screen)
      scrollable.appendChild(scrollbar)
      this.element.appendChild(viewport)
      this.element.appendChild(scrollable)
    }
    open(container: HTMLElement) { container.appendChild(this.element) }
    loadAddon() { /* no-op */ }
    resize(cols: number, rows: number) {
      this.cols = cols
      this.rows = rows
      resizeSpy(cols, rows)
    }
    refresh() { /* no-op */ }
    dispose() { /* no-op */ }
    write = writeSpy
    writeln() { /* no-op */ }
    clear() { /* no-op */ }
    attachCustomKeyEventHandler() { /* no-op */ }
    onData(handler: (data: string) => void) { dataHandlers.push(handler); return { dispose: () => undefined } }
    onResize(handler: (size: { cols: number; rows: number }) => void) {
      resizeHandlers.push(handler)
      return { dispose: () => undefined }
    }
    onSelectionChange() { return { dispose: () => undefined } }
    onWriteParsed() { return { dispose: () => undefined } }
    onBell() { return { dispose: () => undefined } }
    hasSelection() { return false }
    getSelection() { return '' }
    clearSelection() { /* no-op */ }
  }
  return { Terminal: FakeXTerm }
})

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class { fit() { /* no-op */ } },
}))

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {},
}))

// jsdom reports clientHeight = 0 which prevents Terminal from flipping
// containerReady. Override on the prototype for the duration of the test.
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 400,
  })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 800,
  })
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      return this.classList.contains('vertical') ? 14 : 0
    },
  })

  class FakeWebSocket {
    static CONNECTING = 0 as const
    static OPEN = 1 as const
    static CLOSING = 2 as const
    static CLOSED = 3 as const
    readyState = 1
    onopen: ((e: Event) => void) | null = null
    onmessage: ((e: MessageEvent) => void) | null = null
    onerror: ((e: Event) => void) | null = null
    onclose: ((e: CloseEvent) => void) | null = null
    constructor(url?: string) {
      wsUrls.push(String(url ?? ''))
      wsInstances.push(this)
      setTimeout(() => {
        this.onopen?.(new Event('open'))
        this.onmessage?.({ data: '' } as MessageEvent) // The answer to the size.
        this.onmessage?.({ data: 'repaint' } as MessageEvent) // The repaint of tmux.
      }, 0)
    }
    send(data: string) { wsSends.push(data) }
    close() { this.readyState = 3 }
  }
  vi.stubGlobal('WebSocket', FakeWebSocket)

  vi.stubGlobal('ResizeObserver', class {
    observe() { /* no-op */ }
    disconnect() { /* no-op */ }
    unobserve() { /* no-op */ }
  })

  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }))

  focusSpy.mockClear()
  blurSpy.mockClear()
  resizeSpy.mockClear()
  clearSpy.mockClear()
  wsSends.length = 0
  wsUrls.length = 0
  resizeHandlers.length = 0
  dataHandlers.length = 0
  wsInstances.length = 0
  oscHandlers.clear()
  document.documentElement.style.setProperty('--sol-editor-bg', '#fdf6e3')
  document.documentElement.style.setProperty('--sol-editor-fg', '#657b83')
  document.documentElement.style.setProperty('--sol-text', '#657b83')
  document.documentElement.style.setProperty('--sol-blue', '#268bd2')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.resetModules() // `takeRequest` keeps the last key.
})

// Import Terminal AFTER mocks are set up (dynamic import inside test to
// ensure the mock factories register before module evaluation).
async function loadTerminal() {
  const mod = await import('../Terminal')
  return mod.Terminal
}

describe('Terminal focus handoff', () => {
  it('refocuses xterm when sessionName prop changes', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    // At least one focus call from the mount lifecycle — clear it so we only
    // measure the session-change behavior.
    expect(focusSpy).toHaveBeenCalled()
    focusSpy.mockClear()

    rerender(<Terminal sessionName="session-b" />)
    expect(focusSpy).toHaveBeenCalledTimes(1)

    rerender(<Terminal sessionName="session-c" />)
    expect(focusSpy).toHaveBeenCalledTimes(2)
  })

  it('does not call focus on unrelated prop changes', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    focusSpy.mockClear()

    // Change an unrelated prop; focus should not fire.
    rerender(<Terminal sessionName="session-a" projectName="proj-1" />)
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('lets Codex receive OSC color report queries without swallowing color setters', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="codex-session" provider="codex" />)

    for (const id of [10, 11, 12]) {
      const handler = oscHandlers.get(id)?.at(-1)
      expect(handler).toBeDefined()
      expect(handler?.('?')).toBe(false)
      expect(handler?.('?;?')).toBe(false)
      expect(handler?.('rgb:ffff/ffff/ffff')).toBe(false)
      expect(handler?.('#ffffff')).toBe(false)
      expect(handler?.('rgb:ffff/ffff/ffff;?')).toBe(false)
    }
  })

  it('still suppresses OSC color report queries for non-Codex sessions', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="shell-1" provider="shell" />)

    for (const id of [10, 11, 12]) {
      const handler = oscHandlers.get(id)?.at(-1)
      expect(handler).toBeDefined()
      expect(handler?.('?')).toBe(true)
      expect(handler?.('?;?')).toBe(true)
      expect(handler?.('rgb:ffff/ffff/ffff')).toBe(false)
    }
  })

  it('updates the OSC color query policy when provider changes', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" provider="shell" />)
    const handler = oscHandlers.get(11)?.at(-1)
    expect(handler).toBeDefined()
    expect(handler?.('?')).toBe(true)

    rerender(<Terminal sessionName="session-a" provider="codex" />)
    expect(handler?.('?')).toBe(false)
  })

  it('infers Codex OSC color passthrough from the session name before metadata arrives', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="codex-new-session" />)

    const handler = oscHandlers.get(11)?.at(-1)
    expect(handler).toBeDefined()
    expect(handler?.('?')).toBe(false)
  })

  it('reserves one cell as a right clip cushion without counting hidden xterm scrollbars', async () => {
    const Terminal = await loadTerminal()
    const { container } = render(<Terminal sessionName="session-a" />)

    await waitFor(() => {
      expect(resizeSpy).toHaveBeenCalledWith(79, 20)
    })
    expect(container.querySelector<HTMLElement>('.yaco-terminal-xterm')?.style.getPropertyValue('--yaco-terminal-right-clip-cushion')).toBe('10px')
  })

  it('passes the resolved terminal palette to the terminal websocket', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)

    await waitFor(() => {
      expect(wsUrls.length).toBeGreaterThan(0)
    })
    const url = decodeURIComponent(wsUrls[0]!)
    expect(url).toContain('fg=#657b83')
    expect(url).toContain('bg=#fdf6e3')
    expect(url).toContain('cursor=#657b83')
  })

  it('sends external terminal text as text-paste instead of raw input', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    await waitFor(() => {
      expect(wsSends.some(data => data.includes('"resize"'))).toBe(true)
    })
    wsSends.length = 0

    rerender(<Terminal sessionName="session-a" sendText="hello codex" sendTextKey={1} />)

    await waitFor(() => {
      expect(wsSends).toContain(JSON.stringify({ type: 'text-paste', data: 'hello codex' }))
    })
    expect(wsSends).not.toContain(JSON.stringify({ type: 'input', data: 'hello codex' }))
  })
})

// A kept-but-hidden pane (PanelGroup's keep-alive) must not act like a visible one:
// its tmux client is still attached, so pushing its size to the PTY would resize the
// tmux window under a device that is actually looking at that session, and it must not
// hold keyboard focus.
describe('Terminal visibility', () => {
  const resizes = () => wsSends.filter((s) => JSON.parse(s).type === 'resize')
  const fireXtermResize = () => { for (const h of resizeHandlers) h({ cols: 100, rows: 30 }) }

  it('does not push a refit to the PTY while hidden', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))

    rerender(<Terminal sessionName="session-a" visible={false} />)
    wsSends.length = 0
    fireXtermResize()

    expect(resizes(), 'a hidden pane must not resize its tmux window').toHaveLength(0)
  })

  it('hands the PTY its current size when it becomes visible again', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    rerender(<Terminal sessionName="session-a" visible={false} />)
    wsSends.length = 0

    rerender(<Terminal sessionName="session-a" visible />)

    expect(resizes(), 'the size it reached while hidden is sent once on show').toHaveLength(1)
  })

  it('does not re-attach a dropped socket until the pane is visible again', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    rerender(<Terminal sessionName="session-a" visible={false} />)

    // The socket drops while nobody is looking at this pane. Re-attaching would hand
    // the server this pane's cols/rows, which it applies with `tmux resize-window`.
    const dropped = wsInstances[0]
    dropped.readyState = 3
    dropped.onclose?.({ code: 1006 } as CloseEvent)
    // Past the reconnect backoff (1000ms base x 0.5-1.5 jitter), so this is a real
    // "never reconnects", not "has not reconnected yet".
    await new Promise((r) => setTimeout(r, 2_000))
    expect(wsUrls, 'a hidden pane must not re-attach').toHaveLength(1)

    // Showing the pane attaches at once: the user waits for it.
    rerender(<Terminal sessionName="session-a" visible />)
    expect(wsUrls).toHaveLength(2)
  })

  it('a late close of a socket that was replaced makes no third one', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible />)
    expect(wsUrls).toHaveLength(1)
    // Hidden before the socket opens, so it is closed again, and shown before the
    // close comes back from the server.
    rerender(<Terminal sessionName="session-a" visible={false} />)
    await waitFor(() => expect(wsInstances[0].readyState).toBe(3))
    rerender(<Terminal sessionName="session-a" visible />)
    expect(wsUrls).toHaveLength(2)
    wsInstances[0].onclose?.({ code: 1005 } as CloseEvent)
    await new Promise((r) => setTimeout(r, 2_000))
    expect(wsUrls).toHaveLength(2)
  })

  it('never attaches while hidden: not on mount, not on a backoff armed while visible', async () => {
    const Terminal = await loadTerminal()

    // Mounting hidden (a lazily imported Terminal whose chunk resolves after a tab
    // switch) must not attach — the attach itself sizes the tmux window.
    const first = render(<Terminal sessionName="session-a" visible={false} />)
    await new Promise((r) => setTimeout(r, 100))
    expect(wsUrls, 'a pane that mounts hidden must not attach').toHaveLength(0)
    first.unmount()
    wsUrls.length = 0
    wsInstances.length = 0

    // A reconnect armed WHILE VISIBLE must not fire after the user switches away.
    const second = render(<Terminal sessionName="session-b" visible />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    const dropped = wsInstances[0]
    dropped.readyState = 3
    dropped.onclose?.({ code: 1006 } as CloseEvent)   // backoff timer now armed
    second.rerender(<Terminal sessionName="session-b" visible={false} />)

    await new Promise((r) => setTimeout(r, 2_000))
    expect(wsUrls, 'the armed backoff must not attach a hidden pane').toHaveLength(1)
  })

  it('takes focus on the hidden -> visible edge, and never while hidden', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible />)
    rerender(<Terminal sessionName="session-a" visible={false} />)
    focusSpy.mockClear()

    // Still hidden: a session rebind must not pull focus into an unseen pane.
    rerender(<Terminal sessionName="session-b" visible={false} />)
    expect(focusSpy).not.toHaveBeenCalled()

    rerender(<Terminal sessionName="session-b" visible />)
    expect(focusSpy).toHaveBeenCalledTimes(1)
  })

  it('reports the focus to the tab that shows it now', async () => {
    const Terminal = await loadTerminal()
    const heard: string[] = []
    const view = (tab: string, visible: boolean) => <Terminal sessionName="session-a" visible={visible} onFocus={() => heard.push(tab)} />
    const { rerender, container } = render(view('t1', true))
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    rerender(view('t1', false))
    heard.length = 0
    focusSpy.mockImplementationOnce(() => { container.querySelector('.xterm-screen')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
    rerender(view('t3', true))
    expect(new Set(heard)).toEqual(new Set(['t3']))
  })

  it('gives up the focus when it is hidden', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible />)
    expect(blurSpy).not.toHaveBeenCalled()
    rerender(<Terminal sessionName="session-a" visible={false} />)
    expect(blurSpy).toHaveBeenCalledTimes(1)
  })

  it('a socket that is stable gets all its retries back, also after such a late close', async () => {
    const Terminal = await loadTerminal()
    const onDisconnect = vi.fn()
    vi.useFakeTimers()
    try {
      const view = (visible: boolean) => <Terminal sessionName="session-a" visible={visible} onDisconnect={onDisconnect} />
      const { rerender } = render(view(true))
      const drop = (i: number) => {
        wsInstances[i].onopen?.(new Event('open'))
        Object.assign(wsInstances[i], { readyState: 3, onopen: null })
        wsInstances[i].onclose?.({ code: 1006 } as CloseEvent)
      }
      // Five failures use up the retries; the sixth would end the terminal.
      for (let i = 0; i < 5; i++) {
        drop(i)
        while (wsInstances.length === i + 1) vi.advanceTimersToNextTimer()
      }
      rerender(view(false))
      vi.advanceTimersByTime(5) // It opens hidden, so it closes again.
      rerender(view(true))
      expect(wsInstances).toHaveLength(7)
      vi.advanceTimersByTime(5)
      wsInstances[5].onclose?.({ code: 1005 } as CloseEvent)
      vi.advanceTimersByTime(6_000)
      drop(6)
      expect(onDisconnect).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells one time that the session draws in it', async () => {
    const Terminal = await loadTerminal()
    const onAttach = vi.fn()
    render(<Terminal sessionName="session-a" onAttach={onAttach} />)
    const socket = wsInstances.at(-1)!
    await waitFor(() => expect(onAttach).toHaveBeenCalled())
    act(() => { socket.onmessage?.({ data: '$ ' } as MessageEvent); socket.onmessage?.({ data: 'ls' } as MessageEvent) })
    expect(onAttach).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['stays while the server does not answer', false],
    ['goes when the server drops it again and again', true],
  ])('a terminal %s', async (_, answers) => {
    const Terminal = await loadTerminal()
    const onDisconnect = vi.fn()
    vi.useFakeTimers()
    try {
      render(<Terminal sessionName="session-b" onDisconnect={onDisconnect} />)
      for (let i = 0; i < 12; i++) {
        const socket = wsInstances.at(-1)!
        if (answers) socket.onopen?.(new Event('open'))
        Object.assign(socket, { readyState: 3, onopen: null })
        socket.onclose?.({ code: 1006 } as CloseEvent)
        // Up to the next socket, before its own open event.
        while (wsInstances.at(-1) === socket && vi.getTimerCount() > 0) vi.advanceTimersToNextTimer()
      }
      expect(onDisconnect.mock.calls.length > 0).toBe(answers)
    } finally {
      vi.useRealTimers()
    }
  })

  it('an image that is read after the switch away is not pasted', async () => {
    const Terminal = await loadTerminal()
    const { container, rerender } = render(<Terminal sessionName="session-a" visible />)
    const pasted = () => wsSends.filter(s => JSON.parse(s).type === 'image-paste').length
    let read = () => {}
    const paste = () => {
      const file = { type: 'image/png', arrayBuffer: () => new Promise<ArrayBuffer>((resolve) => { read = () => resolve(new ArrayBuffer(4)) }) }
      const event = Object.assign(new Event('paste', { bubbles: true }), {
        clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] },
      })
      container.querySelector('.xterm-screen')!.dispatchEvent(event)
    }
    paste()
    read()
    await waitFor(() => expect(pasted()).toBe(1))
    paste()
    rerender(<Terminal sessionName="session-a" visible={false} />)
    read()
    await new Promise(r => setTimeout(r, 20))
    expect(pasted()).toBe(1)
  })

  it('shows why the server did not paste an image, and writes nothing of it to the terminal', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    await waitFor(() => expect(wsSends).toHaveLength(1))
    writeSpy.mockClear()
    const report = new TextEncoder().encode(JSON.stringify({ type: 'image-paste-failed', reason: 'only PNG' }))
    act(() => wsInstances[0].onmessage?.({ data: report.buffer } as MessageEvent))
    expect(toastError).toHaveBeenCalledWith('The image was not pasted', expect.objectContaining({ description: 'only PNG' }))
    expect(writeSpy).not.toHaveBeenCalled()
  })

  it('an image that is pasted during the check stays behind the text before it, and survives a dead socket', async () => {
    const Terminal = await loadTerminal()
    const { container, rerender } = render(<Terminal sessionName="session-a" sendTextKey={0} />)
    const sent = () => wsSends.map(s => JSON.parse(s).type).filter(type => type !== 'resize' && type !== 'hidden')
    await waitFor(() => expect(wsSends).toHaveLength(1))
    rerender(<Terminal sessionName="session-a" sendTextKey={0} visible={false} />)
    rerender(<Terminal sessionName="session-a" sendTextKey={0} visible />)
    rerender(<Terminal sessionName="session-a" sendTextKey={1} sendText="look at" />)
    const file = { type: 'image/png', arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)) }
    container.querySelector('.xterm-screen')!.dispatchEvent(Object.assign(new Event('paste', { bubbles: true }), {
      clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] },
    }))
    await new Promise(r => setTimeout(r, 20))
    expect(sent()).toEqual([])
    wsInstances[0].readyState = 3
    wsInstances[0].onclose?.({ code: 1006 } as CloseEvent)
    await waitFor(() => expect(sent()).toEqual(['text-paste', 'image-paste']), { timeout: 3000 })
    expect(wsInstances).toHaveLength(2)
  })

  it('leaves the focus alone on mount and on show when another pane has it', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible takesFocus={false} />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    rerender(<Terminal sessionName="session-a" visible={false} takesFocus={false} />)
    rerender(<Terminal sessionName="session-a" visible takesFocus={false} />)
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('takes the focus when a pane that is on screen gets the workspace focus', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" takesFocus={false} />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    rerender(<Terminal sessionName="session-a" takesFocus />)
    expect(focusSpy, 'another pane has the workspace focus').not.toHaveBeenCalled()
    rerender(<Terminal sessionName="session-a" takesFocus focused />)
    expect(focusSpy).toHaveBeenCalledTimes(1)
    rerender(<Terminal sessionName="session-a" visible={false} takesFocus={false} />)
    rerender(<Terminal sessionName="session-a" visible={false} takesFocus focused />)
    expect(focusSpy).toHaveBeenCalledTimes(1)
  })

  it('does not open the keyboard of a touch screen when its pane gets the workspace focus', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener: () => {}, removeEventListener: () => {} }))
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" takesFocus={false} />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    rerender(<Terminal sessionName="session-a" takesFocus focused />)
    expect(focusSpy).not.toHaveBeenCalled()
  })
})

describe('Terminal in a page that was in the background', () => {
  let hidden = false
  const setHidden = (value: boolean) => {
    hidden = value
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const drop = () => {
    const ws = wsInstances.at(-1)!
    ws.readyState = 3
    ws.onclose?.({ code: 1006 } as CloseEvent)
  }
  beforeEach(() => {
    hidden = false
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not spend its retries, and attaches at once when the page is shown', async () => {
    const Terminal = await loadTerminal()
    const onDisconnect = vi.fn()
    render(<Terminal sessionName="session-a" onDisconnect={onDisconnect} />)
    setHidden(true)
    drop()
    for (let i = 0; i < 10; i++) {
      const count = wsInstances.length
      vi.advanceTimersByTime(30_000)
      if (wsInstances.length > count) drop()
    }
    expect(onDisconnect).not.toHaveBeenCalled()
    expect(wsInstances).toHaveLength(1)

    setHidden(false)
    expect(wsInstances).toHaveLength(2)
  })

  it('gets all its retries back and skips the backoff on each return', async () => {
    const Terminal = await loadTerminal()
    const onDisconnect = vi.fn()
    render(<Terminal sessionName="session-a" onDisconnect={onDisconnect} />)
    for (let i = 1; i <= 7; i++) {
      drop()
      setHidden(true)
      setHidden(false)
      expect(wsInstances).toHaveLength(i + 1)
    }
    expect(onDisconnect).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30_000)
    expect(wsInstances, 'the canceled backoff makes no second socket').toHaveLength(8)
  })

  it('attaches again after a detach, and closes only when the session ended', async () => {
    const Terminal = await loadTerminal()
    const onDisconnect = vi.fn()
    render(<Terminal sessionName="session-a" onDisconnect={onDisconnect} />)
    const close = (code: number) => {
      const socket = wsInstances.at(-1)!
      socket.readyState = 3
      act(() => socket.onclose?.({ code } as CloseEvent))
      vi.advanceTimersByTime(0)
    }
    vi.advanceTimersByTime(0)
    close(4004)
    expect(wsInstances).toHaveLength(2)
    expect(onDisconnect).not.toHaveBeenCalled()
    close(4001)
    expect(wsInstances).toHaveLength(2)
    expect(onDisconnect).toHaveBeenCalledTimes(1)
  })

  it('attaches again at once after a lost connection, and then waits longer each time', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    vi.advanceTimersByTime(0)
    drop()
    vi.advanceTimersByTime(0)
    expect(wsInstances).toHaveLength(2)

    Object.assign(wsInstances[1], { onopen: null }) // No server answers.
    drop()
    vi.advanceTimersByTime(499)
    expect(wsInstances, 'the pages do not all come back at the same time').toHaveLength(2)
    vi.advanceTimersByTime(1_001)
    expect(wsInstances).toHaveLength(3)
  })

  it('does not attach at once to a server that is overloaded', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    vi.advanceTimersByTime(0)
    wsInstances[0].readyState = 3
    wsInstances[0].onclose?.({ code: 4002 } as CloseEvent)
    vi.advanceTimersByTime(2_499)
    expect(wsInstances).toHaveLength(1)
  })

  it('writes to a socket that looks open, so that a dead one closes', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    setHidden(true)
    wsSends.length = 0
    setHidden(false)
    expect(wsSends.map(s => JSON.parse(s))).toEqual([expect.objectContaining({ type: 'resize', claim: true })])
    expect(wsInstances).toHaveLength(1)
  })

  it('tells the server that it is hidden, and takes the window back when it shows again', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    vi.advanceTimersByTime(0)
    wsSends.length = 0
    rerender(<Terminal sessionName="session-a" visible={false} />)
    rerender(<Terminal sessionName="session-a" visible />)
    expect(wsSends.map(s => JSON.parse(s))).toEqual([{ type: 'hidden' }, expect.objectContaining({ type: 'resize', claim: true })])
  })

  it('replaces a socket that does not answer that write, and sends the paste of the meantime there', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" sendTextKey={0} />)
    vi.advanceTimersByTime(0)
    setHidden(true)
    setHidden(false)
    wsInstances[0].onmessage?.({ data: 'output from before the sleep' } as MessageEvent)
    setHidden(true)
    setHidden(false)
    rerender(<Terminal sessionName="session-a" sendTextKey={1} sendText="paste" />)
    vi.advanceTimersByTime(999)
    expect(wsInstances).toHaveLength(1)
    expect(wsSends.some(s => s.includes('paste'))).toBe(false)
    vi.advanceTimersByTime(1)
    expect(wsInstances).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(wsSends.filter(s => s.includes('paste'))).toHaveLength(1)
  })

  it('checks a pane that was hidden when it is shown', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    vi.advanceTimersByTime(0)
    rerender(<Terminal sessionName="session-a" visible={false} />)
    vi.advanceTimersByTime(60_000)
    rerender(<Terminal sessionName="session-a" visible />)
    vi.advanceTimersByTime(5_000)
    expect(wsInstances).toHaveLength(2)
  })

  it('waits for the answer while output comes', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    vi.advanceTimersByTime(0)
    setHidden(true)
    setHidden(false)
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(900)
      wsInstances[0].onmessage?.({ data: 'output' } as MessageEvent)
    }
    expect(wsInstances).toHaveLength(1)
    vi.advanceTimersByTime(5_000)
    expect(wsInstances).toHaveLength(2)
  })

  it('an answer to a resize from before the sleep does not end the check', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" sendTextKey={0} />)
    vi.advanceTimersByTime(0)
    const answer = () => wsInstances[0].onmessage?.({ data: '' } as MessageEvent)
    resizeHandlers[0]({ cols: 80, rows: 12 })
    setHidden(true)
    setHidden(false)
    rerender(<Terminal sessionName="session-a" sendTextKey={1} sendText="paste" />)
    answer()
    expect(wsSends.some(s => s.includes('paste')), 'a paste is not for a socket that can be dead').toBe(false)
    vi.advanceTimersByTime(5_000)
    expect(wsInstances).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(wsSends.filter(s => s.includes('paste'))).toHaveLength(1)
  })

  it.each([
    ['four times its first answer', 600, 2_400],
    ['five seconds at most', 3_000, 5_000],
  ])('a slow connection gets more time: %s', async (_, first, limit) => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    const [ws] = wsInstances
    ws.onopen!(new Event('open'))
    ws.onopen = null
    vi.setSystemTime(Date.now() + first)
    ws.onmessage!({ data: '' } as MessageEvent)
    vi.advanceTimersByTime(0)
    setHidden(true)
    setHidden(false)
    vi.advanceTimersByTime(limit - 1)
    expect(wsInstances).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(wsInstances).toHaveLength(2)
  })

  it('keeps a socket that answers', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    vi.advanceTimersByTime(0)
    setHidden(true)
    setHidden(false)
    wsInstances[0].onmessage?.({ data: '' } as MessageEvent)
    vi.advanceTimersByTime(30_000)
    expect(wsInstances).toHaveLength(1)
  })
})

describe('Terminal that becomes visible while the user types elsewhere', () => {
  const field = (html: string) => {
    document.body.insertAdjacentHTML('beforeend', html)
    const el = document.body.lastElementChild as HTMLElement
    el.focus()
    expect(document.activeElement).toBe(el)
    return el
  }

  it.each(['<textarea></textarea>', '<input>', '<div contenteditable="true" tabindex="0"></div>'])('%s keeps the focus', async (html) => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible={false} takesFocus="unless-typing" />)
    const el = field(html)
    rerender(<Terminal sessionName="session-a" visible takesFocus="unless-typing" />)
    expect(focusSpy).not.toHaveBeenCalled()

    rerender(<Terminal sessionName="session-a" visible={false} takesFocus />)
    rerender(<Terminal sessionName="session-a" visible takesFocus />)
    expect(focusSpy, 'a switch to this pane does take it').toHaveBeenCalledTimes(1)
    el.remove()
  })

  it.each([
    ['a dialog', '<div role="dialog"><textarea></textarea></div>', 0],
    ['an open menu', '<div role="menu"><div role="menuitem" tabindex="0"></div></div>', 0],
    ['a menu that closes after a choice', '<div role="menu" data-exiting="true"><div role="menuitem" tabindex="0"></div></div>', 1],
  ])('%s, and a pane with the workspace focus', async (_what, html, taken) => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible={false} />)
    document.body.insertAdjacentHTML('beforeend', html)
    const popup = document.body.lastElementChild!
    popup.querySelector<HTMLElement>('textarea, [tabindex]')!.focus()
    expect(popup.contains(document.activeElement)).toBe(true)
    rerender(<Terminal sessionName="session-a" visible />)
    expect(focusSpy).toHaveBeenCalledTimes(taken)
    popup.remove()
  })

  it('takes the focus when no input has it', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" visible={false} takesFocus="unless-typing" />)
    rerender(<Terminal sessionName="session-a" visible takesFocus="unless-typing" />)
    expect(focusSpy).toHaveBeenCalledTimes(1)
  })
})

describe('Text that does not arrive', () => {
  beforeEach(() => { toastSpy.mockReset(); writeTextToClipboard.mockReset() })
  const copyFromToast = () => toastSpy.mock.lastCall![1].action.onClick()

  it('a copy of a program that the browser refuses is offered again as a button', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    const osc52 = oscHandlers.get(52)!.at(-1)!
    writeTextToClipboard.mockResolvedValue(true)
    await osc52(`c;${btoa('copied')}`)
    await waitFor(() => expect(writeTextToClipboard).toHaveBeenCalledTimes(1))
    expect(toastSpy).not.toHaveBeenCalled()

    writeTextToClipboard.mockResolvedValueOnce(false)
    await osc52(`c;${btoa('refused')}`)
    await waitFor(() => expect(toastSpy).toHaveBeenCalledTimes(1))
    copyFromToast()
    expect(writeTextToClipboard).toHaveBeenLastCalledWith('refused')
  })

  it('a paste over the limit of the server is not sent, and its text can be copied', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    await waitFor(() => expect(wsSends).toHaveLength(1))
    const pastes = () => wsSends.map(s => JSON.parse(s)).filter(m => m.type === 'text-paste')
    const fits = 'é'.repeat(500_000)
    rerender(<Terminal sessionName="session-a" sendText={fits} sendTextKey={1} />)
    await waitFor(() => expect(pastes()).toHaveLength(1))
    expect(toastSpy).not.toHaveBeenCalled()

    rerender(<Terminal sessionName="session-a" sendText={`${fits}!`} sendTextKey={2} />)
    expect(pastes()).toHaveLength(1)
    writeTextToClipboard.mockResolvedValue(true)
    copyFromToast()
    expect(writeTextToClipboard).toHaveBeenLastCalledWith(`${fits}!`)
  })
})

describe('Theme change', () => {
  it('sends the new palette to the server', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    await waitFor(() => expect(wsSends).toHaveLength(1))
    document.documentElement.style.setProperty('--sol-editor-bg', '#002b36')
    document.documentElement.dataset.theme = 'dark'
    await waitFor(() => expect(wsSends.map(s => JSON.parse(s))).toContainEqual(
      expect.objectContaining({ type: 'terminal-theme', background: '#002b36' })))
    document.documentElement.removeAttribute('style')
    delete document.documentElement.dataset.theme
  })
})

describe('Contrast floor', () => {
  it('is the higher one of the provider and the theme, and follows a new theme', async () => {
    const Terminal = await loadTerminal()
    const { setSkin } = await import('../../lib/skin')
    const colors: [string, string, string, string] = ['', '', '', '']
    const theme = { id: 'x', name: 'x', light: colors, dark: colors, load: async () => ({ default: ':root { --sol-ansi-contrast: 4 }' }) }
    render(<Terminal sessionName="shell-a" />)
    await waitFor(() => expect(wsSends).toHaveLength(1))
    const floor = () => lastTermOptions.minimumContrastRatio
    const plain = floor()
    await act(() => setSkin('x', [theme]))
    expect(floor()).toBe(4)
    await act(() => setSkin(null))
    expect(floor()).toBe(plain)
  })
})

describe('Key bar arrows with a modifier', () => {
  it.each([
    ['Shift modifier', '\x1b[1;2D'],
    ['Meta modifier', '\x1b[1;3D'],
    ['Control modifier', '\x1b[1;5D'],
  ])('%s', async (modifier, sequence) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    fireEvent.pointerDown(screen.getByLabelText('Show more terminal keys'))
    fireEvent.pointerDown(screen.getByLabelText(modifier))
    fireEvent.click(screen.getByLabelText('Left arrow'))
    const inputs = () => wsSends.map(s => JSON.parse(s)).filter(m => m.type === 'input')
    await waitFor(() => expect(inputs()).toEqual([{ type: 'input', data: sequence }]))
  })

  it('a modifier is for one typed character', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    const Terminal = await loadTerminal()
    const { container } = render(<Terminal sessionName="session-a" />)
    fireEvent.pointerDown(screen.getByLabelText('Show more terminal keys'))
    fireEvent.pointerDown(screen.getByLabelText('Control modifier'))
    const type = (data: string) => fireEvent(container.querySelector('.xterm-screen')!, new InputEvent('input', { inputType: 'insertText', data, bubbles: true }))
    const inputs = () => wsSends.map(s => JSON.parse(s)).filter(m => m.type === 'input').map(m => m.data)
    type('c')
    await waitFor(() => expect(inputs()).toEqual(['\x03']))
    type('c')
    await waitFor(() => expect(inputs()).toEqual(['\x03', 'c']))
  })
})

it('the mouse and the answers of xterm do not use up a modifier', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  const Terminal = await loadTerminal()
  render(<Terminal sessionName="session-a" />)
  fireEvent.pointerDown(screen.getByLabelText('Show more terminal keys'))
  fireEvent.pointerDown(screen.getByLabelText('Control modifier'))
  const reports = ['\x1b[I', '\x1b[<0;10;5M', '\x1b[<0;10;5m', '\x1b[?1;2c']
  for (const data of [...reports, 'c', 'c']) act(() => { dataHandlers[0](data) })
  await waitFor(() => expect(wsSends.map(s => JSON.parse(s)).filter(m => m.type === 'input').map(m => m.data)).toEqual([...reports, '\x03', 'c']))
})

describe('A terminal that gets another session', () => {
  it('ends the typing when the user did not choose it', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" takesFocus />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    focusSpy.mockClear()
    rerender(<Terminal sessionName="session-b" takesFocus="unless-typing" />)
    expect(blurSpy).toHaveBeenCalled()
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('keeps it when the user chose it', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" takesFocus />)
    await waitFor(() => expect(wsUrls).toHaveLength(1))
    rerender(<Terminal sessionName="session-b" takesFocus />)
    expect(blurSpy).not.toHaveBeenCalled()
  })
})

it('sends a text that came before the terminal was on screen, one time', async () => {
  const Terminal = await loadTerminal()
  const pasted = () => wsSends.filter(s => JSON.parse(s).type === 'text-paste').length
  const first = render(<Terminal sessionName="session-a" sendText="dictated" sendTextKey={5} />)
  await waitFor(() => expect(pasted()).toBe(1))
  first.unmount()
  render(<Terminal sessionName="session-a" sendText="dictated" sendTextKey={5} />)
  await waitFor(() => expect(wsInstances).toHaveLength(2))
  await new Promise(r => setTimeout(r, 20))
  expect(pasted()).toBe(1)
})

it('cells of a table are pasted as text and not as their picture', async () => {
  const Terminal = await loadTerminal()
  const { container } = render(<Terminal sessionName="session-a" />)
  const file = { type: 'image/png', arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)) }
  const event = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), {
    clipboardData: { types: ['text/plain', 'text/html', 'Files'], items: [{ kind: 'string', type: 'text/plain' }, { kind: 'string', type: 'text/html' }, { kind: 'file', type: 'image/png', getAsFile: () => file }] },
  })
  container.querySelector('.xterm-screen')!.dispatchEvent(event)
  await new Promise(r => setTimeout(r, 20))
  expect(event.defaultPrevented).toBe(false)
  expect(wsSends.filter(s => JSON.parse(s).type === 'image-paste')).toEqual([])
})

describe('Input while the socket is not open', () => {
  const sent = () => wsSends.map(s => JSON.parse(s)).filter(m => m.type !== 'resize' && m.type !== 'hidden').map(m => `${m.type}:${m.data}`)
  const open = () => {
    const ws = wsInstances.at(-1)!
    ws.readyState = 1
    ws.onopen?.(new Event('open'))
  }
  const message = (data: string) => wsInstances.at(-1)!.onmessage?.({ data } as MessageEvent)
  const repaint = () => message('repaint')
  const close = () => {
    const ws = wsInstances.at(-1)!
    ws.readyState = 3
    ws.onclose?.({ code: 1006 } as CloseEvent)
  }
  const pressLeft = () => fireEvent.click(screen.getByLabelText('Left arrow'))
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    vi.useFakeTimers()
  })
  afterEach(() => { vi.useRealTimers() })

  it('keys and a paste wait while it connects, in their order', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    wsInstances[0].readyState = 0
    pressLeft()
    rerender(<Terminal sessionName="session-a" sendText="dictated" sendTextKey={1} />)
    pressLeft()
    open()
    pressLeft()
    expect(sent(), 'an open socket is not yet an attached terminal').toEqual([])
    message('')
    expect(sent(), 'an answer to a resize can come before tmux draws').toEqual([])
    repaint()
    expect(sent()).toEqual(['input:\x1bOD', 'text-paste:dictated', 'input:\x1bOD', 'input:\x1bOD'])
  })

  it('keys that wait for the check of a good socket all arrive, also after a slow answer', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    open()
    vi.setSystemTime(Date.now() + 1_500) // A slow connection.
    message('')
    vi.advanceTimersByTime(0)
    rerender(<Terminal sessionName="session-a" visible={false} />)
    rerender(<Terminal sessionName="session-a" visible />)
    pressLeft()
    vi.advanceTimersByTime(4_000)
    pressLeft()
    expect(sent()).toEqual([])
    message('')
    expect(sent()).toEqual(['input:\x1bOD', 'input:\x1bOD'])
    expect(wsInstances).toHaveLength(1)
  })

  it('a paste survives an attach that the server refuses', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    wsInstances[0].readyState = 0
    rerender(<Terminal sessionName="session-a" sendText="dictated" sendTextKey={1} />)
    open()
    expect(sent(), 'nothing goes to a socket that can still be refused').toEqual([])
    close()
    while (wsInstances.length === 1) vi.advanceTimersToNextTimer()
    open()
    repaint()
    expect(sent()).toEqual(['text-paste:dictated'])
  })

  it('keys that waited too long are dropped', async () => {
    const Terminal = await loadTerminal()
    render(<Terminal sessionName="session-a" />)
    wsInstances[0].onopen = null
    wsInstances[0].readyState = 0
    const late = wsInstances[0].onmessage
    wsInstances[0].onmessage = null
    pressLeft()
    vi.advanceTimersByTime(3_000)
    pressLeft()
    wsInstances[0].readyState = 1
    late?.({ data: 'repaint' } as MessageEvent)
    expect(sent()).toHaveLength(1)
  })

  it('after a drop only the paste waits for the next socket', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    close()
    pressLeft()
    rerender(<Terminal sessionName="session-a" sendText="dictated" sendTextKey={1} />)
    while (wsInstances.length === 1) vi.advanceTimersToNextTimer()
    wsInstances[1].readyState = 0
    pressLeft()
    close()
    while (wsInstances.length === 2) vi.advanceTimersToNextTimer()
    open()
    repaint()
    expect(sent()).toEqual(['text-paste:dictated'])
  })

  it('keys and a paste wait for the start of the provider, however long it takes', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" startInput="held" />)
    open()
    repaint()
    pressLeft()
    rerender(<Terminal sessionName="session-a" startInput="held" sendText="dictated" sendTextKey={1} />)
    vi.advanceTimersByTime(4_000)
    repaint()
    expect(sent()).toEqual([])
    rerender(<Terminal sessionName="session-a" sendText="dictated" sendTextKey={1} />)
    expect(sent()).toEqual(['input:\x1bOD', 'text-paste:dictated'])
    pressLeft()
    expect(sent()).toHaveLength(3)
  })

  it('xterm answers tmux during the start, and the mouse is not kept', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" startInput="held" />)
    open()
    repaint()
    const replies = ['\x1b[?1;2c', '\x1b[>0;276;0c', '\x1bP>|xterm.js(6.0)\x1b\\', '\x1b]11;rgb:fd/f6/e3\x1b\\']
    for (const data of [...replies, '\x1b[<64;10;5M', '\x1bP', 'a', '\r']) dataHandlers[0](data)
    expect(sent()).toEqual(replies.map(data => `input:${data}`))
    rerender(<Terminal sessionName="session-a" />)
    expect(sent().slice(replies.length)).toEqual(['input:\x1bP', 'input:a', 'input:\r'])
  })

  it('gives the text back when the agent did not take it: an Enter could answer a dialog', async () => {
    toastSpy.mockClear()
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" startInput="held" />)
    open()
    repaint()
    for (const data of ['f', 'i', 'c', '\x7f', 'x', '\x1b[D', '\r']) dataHandlers[0](data)
    rerender(<Terminal sessionName="session-a" startInput="returned" />)
    for (const data of ['e', 'd', '\r']) { vi.advanceTimersByTime(900); dataHandlers[0](data) }
    rerender(<Terminal sessionName="session-a" />)
    expect(toastSpy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(sent()).toEqual([])
    expect(toastSpy).toHaveBeenCalledOnce()
    toastSpy.mock.calls[0][1].action.onClick()
    expect(writeTextToClipboard).toHaveBeenCalledWith('fix\ned')
    dataHandlers[0]('2')
    expect(sent()).toEqual(['input:2'])
  })

  describe('words from before the terminal', () => {
    beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })))
    const typeEarly = async (text: string) => {
      const { catchTyping } = await import('../../lib/earlyTyping')
      const typing = catchTyping()
      document.querySelector<HTMLTextAreaElement>('[data-early-typing]')!.value = text
      typing.giveTo('session-a')
    }
    it.each([['fix it\n', 'input:fix it\r'], ['line one\nline two', 'text-paste:line one\nline two']])('%j is sent one time, when the provider is ready', async (text, message) => {
      const Terminal = await loadTerminal()
      await typeEarly(text)
      const { rerender } = render(<Terminal sessionName="session-a" startInput="held" />)
      open()
      repaint()
      expect(sent()).toEqual([])
      rerender(<Terminal sessionName="session-a" />)
      expect(sent()).toEqual([message])
    })
    it.each([['session-a', 'claude', 'held'], ['session-a', 'shell', undefined]] as const)('reach %s (%s) in a pane that showed another session', async (session, provider, startInput) => {
      toastSpy.mockClear()
      const Terminal = await loadTerminal()
      const { rerender } = render(<Terminal sessionName="session-b" provider="claude" />)
      open()
      repaint()
      await typeEarly('fix it\n')
      rerender(<Terminal sessionName={session} provider={provider} startInput={startInput} />)
      open()
      repaint()
      rerender(<Terminal sessionName={session} provider={provider} />)
      expect(sent()).toEqual(['input:fix it\r'])
      expect(toastSpy).not.toHaveBeenCalled()
    })
    it.each(['returned', undefined] as const)('are given back when the hold is over (%s): a dialog can be open', async (startInput) => {
      toastSpy.mockClear()
      const Terminal = await loadTerminal()
      await typeEarly('fix it\n')
      render(<Terminal sessionName="session-a" startInput={startInput} />)
      open()
      repaint()
      expect(sent()).toEqual([])
      expect(toastSpy).toHaveBeenCalledOnce()
    })
    it('after a draft go to an agent that runs, as a paste with no Enter, and the terminal takes the focus', async () => {
      toastSpy.mockClear()
      const Terminal = await loadTerminal()
      const { catchTyping } = await import('../../lib/earlyTyping')
      render(<Terminal sessionName="session-a" provider="claude" />)
      open()
      repaint()
      const typing = catchTyping()
      ;(document.activeElement as HTMLTextAreaElement).value = 'yes \n'
      focusSpy.mockClear()
      act(() => typing.giveTo('session-a', { afterDraft: true }))
      expect(sent()).toEqual(['text-paste:yes '])
      expect(focusSpy).toHaveBeenCalled()
      expect(toastSpy).not.toHaveBeenCalled()
    })
    it('wait for the end of a composition, and the terminal then takes the focus', async () => {
      const Terminal = await loadTerminal()
      await typeEarly("ni'hao")
      const field = document.querySelector<HTMLTextAreaElement>('[data-early-typing]')!
      field.dispatchEvent(new Event('compositionstart'))
      focusSpy.mockClear()
      const { rerender } = render(<Terminal sessionName="session-a" startInput="held" />)
      open()
      repaint()
      expect(focusSpy).not.toHaveBeenCalled()
      field.value = '你好'
      act(() => { field.dispatchEvent(new Event('compositionend')) })
      expect(focusSpy).toHaveBeenCalled()
      rerender(<Terminal sessionName="session-a" />)
      expect(sent()).toEqual(['input:你好'])
    })
    it('of another start keep the focus', async () => {
      const Terminal = await loadTerminal()
      const { catchTyping } = await import('../../lib/earlyTyping')
      const typing = catchTyping()
      focusSpy.mockClear()
      render(<Terminal sessionName="session-a" startInput="held" />)
      expect(focusSpy).not.toHaveBeenCalled()
      typing.giveBack()
    })
  })

  it('does not lock out a user who types without a pause', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" startInput="held" />)
    open()
    repaint()
    dataHandlers[0]('a')
    rerender(<Terminal sessionName="session-a" startInput="returned" />)
    for (let i = 0; i < 12; i++) { vi.advanceTimersByTime(500); dataHandlers[0]('b') }
    expect(sent().length).toBeGreaterThan(0)
  })

  it('keeps the text of a start over a lost socket and a late attach', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" startInput="held" />)
    open()
    dataHandlers[0]('a')
    close()
    dataHandlers[0]('b')
    while (wsInstances.length === 1) vi.advanceTimersToNextTimer()
    rerender(<Terminal sessionName="session-a" />)
    vi.advanceTimersByTime(3_000)
    open()
    repaint()
    expect(sent()).toEqual(['input:a', 'input:b'])
  })

  it.each(['another name', 'a close'])('gives the text of a start back at %s', async (end) => {
    toastSpy.mockClear()
    const Terminal = await loadTerminal()
    const { rerender, unmount } = render(<Terminal sessionName="session-a" startInput="held" />)
    open()
    repaint()
    dataHandlers[0]('a')
    if (end === 'a close') unmount()
    else rerender(<Terminal sessionName="session-b" startInput="held" />)
    expect(toastSpy).toHaveBeenCalledOnce()
    expect(sent()).toEqual([])
  })

  it('says nothing when only keys without text were held', async () => {
    toastSpy.mockClear()
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" startInput="held" />)
    open()
    repaint()
    for (const data of ['\x1b[B', '\r']) dataHandlers[0](data)
    rerender(<Terminal sessionName="session-a" startInput="returned" />)
    vi.advanceTimersByTime(1_000)
    expect(sent()).toEqual([])
    expect(toastSpy).not.toHaveBeenCalled()
  })

  it('a paste for one session does not reach the next one', async () => {
    const Terminal = await loadTerminal()
    const { rerender } = render(<Terminal sessionName="session-a" />)
    close()
    rerender(<Terminal sessionName="session-a" sendText="dictated" sendTextKey={1} />)
    rerender(<Terminal sessionName="session-b" sendText="dictated" sendTextKey={1} />)
    open()
    repaint()
    expect(sent()).toEqual([])
  })
})

describe('Terminal font', () => {
  afterEach(() => { Reflect.deleteProperty(document, 'fonts') })

  it('opens only when the web font is there', async () => {
    let arrive = () => {}
    const load = vi.fn(() => new Promise<void>(resolve => { arrive = resolve }))
    Object.defineProperty(document, 'fonts', { configurable: true, value: { check: () => false, load } })
    const Terminal = await loadTerminal()
    const { container } = render(<Terminal sessionName="session-a" />)
    expect(container.querySelector('.xterm-screen')).toBeNull()
    arrive()
    await waitFor(() => expect(container.querySelector('.xterm-screen')).toBeTruthy())
  })

  it('opens with the font that is there when the web font hangs', async () => {
    Object.defineProperty(document, 'fonts', { configurable: true, value: { check: () => false, load: () => new Promise(() => {}) } })
    const Terminal = await loadTerminal()
    const { container } = render(<Terminal sessionName="session-a" />)
    await waitFor(() => expect(container.querySelector('.xterm-screen')).toBeTruthy(), { timeout: 4000 })
  })
})
