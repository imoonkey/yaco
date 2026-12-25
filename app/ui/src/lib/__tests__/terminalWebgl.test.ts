// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'

const state = vi.hoisted(() => ({ start: 'works' as 'works' | 'none' | 'halfway' | 'constructor', live: 0, made: 0 }))
const calls: string[] = []
const lose = vi.fn()

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    canvases: HTMLCanvasElement[] = []
    isLive = false
    constructor() { if (state.start === 'constructor') throw new Error('Safari 15') }
    activate({ element }: Terminal) {
      state.made++
      if (state.start === 'none') throw new Error('WebGL2 not supported')
      const link = document.createElement('canvas')
      link.className = 'xterm-link-layer'
      const drawing = document.createElement('canvas')
      drawing.dataset.gl = 'yes'
      this.canvases = [link, drawing]
      element!.querySelector('.xterm-screen')!.append(...this.canvases)
      if (state.start === 'halfway') { this.canvases = []; throw new Error('no shader') }
      this.isLive = true
      state.live++
    }
    dispose() {
      if (this.isLive) calls.push('dispose')
      for (const canvas of this.canvases) canvas.remove()
      if (this.isLive) state.live--
      this.isLive = false
    }
  },
}))

let resized = () => {}
let parsed = () => {}
const modes: { cursorBlink?: boolean } = {}
let drawWithWebgl: typeof import('../terminalWebgl').drawWithWebgl
const screenShown = vi.fn()
const fit = vi.fn()

function open() {
  const element = document.createElement('div')
  element.innerHTML = '<div class="xterm-screen"></div><textarea></textarea>'
  document.body.replaceChildren(element)
  const term = {
    element,
    rows: 24,
    options: { cursorBlink: true },
    onWriteParsed: (handler: () => void) => { parsed = handler; return { dispose: () => {} } },
    refresh: () => calls.push('refresh'),
    loadAddon: (addon: { activate: (term: Terminal) => void }) => addon.activate(term),
    _core: { coreService: { decPrivateModes: modes }, _renderService: { _handleIntersectionChange: screenShown, clear: () => calls.push('clear'), handleBlur: () => calls.push('blur'), handleFocus: () => calls.push('focus') } },
  } as unknown as Terminal
  const canvases = () => element.querySelectorAll('canvas').length
  const loseContext = () => element.querySelector('canvas[data-gl]')!.dispatchEvent(new Event('webglcontextlost'))
  return { renderer: drawWithWebgl(term, fit), element, canvases, loseContext }
}

beforeEach(async () => {
  vi.resetModules()
  ;({ drawWithWebgl } = await import('../terminalWebgl'))
  delete modes.cursorBlink
  vi.clearAllMocks()
  calls.length = 0
  Object.assign(state, { start: 'works', live: 0, made: 0 })
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback }
    observe() {}
    disconnect() {}
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return (this.dataset.gl ? { getExtension: () => ({ loseContext: lose }) } : null) as never
  })
})

describe('drawWithWebgl', () => {
  it('only a shown terminal has a context, and a hidden one gives it back at once', () => {
    const { renderer, canvases } = open()
    expect(state.live).toBe(0)
    for (let i = 1; i <= 10; i++) {
      renderer.setShown(true)
      renderer.setShown(true)
      expect(state.live).toBe(1)
      expect(screenShown, 'drawn in the first frame').toHaveBeenCalledTimes(i)
      renderer.setShown(false)
      expect([state.live, canvases()]).toEqual([0, 0])
      expect(lose).toHaveBeenCalledTimes(i)
    }
  })

  it('a lost context gives the DOM back at once, each time, until the terminal is shown again', () => {
    const { renderer, canvases, loseContext } = open()
    for (let i = 1; i <= 5; i++) {
      renderer.setShown(true)
      loseContext()
      expect([state.live, canvases(), state.made]).toEqual([0, 0, i])
      renderer.setShown(false)
    }
  })

  it.each(['constructor', 'none', 'halfway'] as const)('a start that fails (%s) leaves the DOM, with nothing above it, and the page has no second try', start => {
    state.start = start
    const { renderer, canvases } = open()
    renderer.setShown(true)
    expect(canvases()).toBe(0)
    expect(lose).toHaveBeenCalledTimes(start === 'halfway' ? 1 : 0)
    state.start = 'works'
    open().renderer.setShown(true)
    expect(state.live).toBe(0)
  })

  it('the way back ends the cursor timer of the addon first, and keeps the focus', () => {
    const { renderer, element, loseContext } = open()
    renderer.setShown(true)
    element.querySelector('textarea')!.focus()
    loseContext()
    expect(calls).toEqual(['blur', 'dispose', 'focus'])
  })

  it('a change of the blinking reaches the addon, one time for each, also by a reset', () => {
    const { renderer } = open()
    renderer.setShown(true)
    for (const [mode, count] of [[undefined, 0], [false, 1], [false, 1], [undefined, 2]] as const) {
      modes.cursorBlink = mode
      parsed()
      expect(calls.filter(call => call === 'clear')).toHaveLength(count)
    }
  })

  it('fits at each change of the renderer on screen and of the WebGL cells, never for DOM cells', () => {
    const { renderer, loseContext } = open()
    resized()
    expect(fit).toHaveBeenCalledTimes(0)
    renderer.setShown(true)
    expect(fit).toHaveBeenCalledTimes(1)
    resized()
    expect(fit).toHaveBeenCalledTimes(2)
    loseContext()
    expect(fit).toHaveBeenCalledTimes(3)
    resized()
    renderer.setShown(false)
    expect(fit).toHaveBeenCalledTimes(3)
  })

  it('a terminal that WebGL drew before fits the DOM cells when WebGL is gone', () => {
    const { renderer } = open()
    renderer.setShown(true)
    renderer.setShown(false)
    state.start = 'none'
    renderer.setShown(true)
    expect(fit).toHaveBeenCalledTimes(2)
  })

  it('the helper canvas of the glyphs, which stays from before, does not hide the context', () => {
    const { renderer, element } = open()
    element.querySelector('.xterm-screen')!.append(document.createElement('canvas'))
    renderer.setShown(true)
    renderer.setShown(false)
    expect(lose).toHaveBeenCalledTimes(1)
  })

  it('a closed terminal keeps no context', () => {
    const { renderer } = open()
    renderer.setShown(true)
    renderer.dispose()
    expect(state.live).toBe(0)
    expect(lose).toHaveBeenCalledTimes(1)
  })
})
