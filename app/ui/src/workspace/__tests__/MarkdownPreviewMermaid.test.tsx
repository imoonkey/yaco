// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { MarkdownPreview } from '../MarkdownPreview'

// Fake mermaid that mimics the real v11 side effect: on a parse failure,
// render() appends its error diagram (id `d<id>`) to document.body and throws,
// leaving an orphan "Syntax error" bomb. A valid render returns svg and cleans
// up after itself.
const BROKEN = 'BROKENDIAGRAM'
const fakeMermaid = {
  initialize: vi.fn(),
  render: vi.fn(async (id: string, text: string) => {
    if (text.includes(BROKEN)) {
      const orphan = document.createElement('div')
      orphan.id = `d${id}`
      orphan.innerHTML = '<svg aria-roledescription="error">Syntax error in text</svg>'
      document.body.appendChild(orphan)
      throw new Error('Parse error on line 1')
    }
    return { svg: '<svg data-ok="1" onload="run()"><style>a{}</style><script>run()</script></svg>' }
  }),
}

// A stale tab after a redeploy: the lazy mermaid chunk is gone and import() rejects.
let loadFails = false
vi.mock('../markdown', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../markdown')>()),
  loadMermaid: () => loadFails
    ? Promise.reject(new Error('Failed to fetch dynamically imported module'))
    : Promise.resolve(fakeMermaid),
}))

const mermaidDoc = (body: string) => '```mermaid\n' + body + '\n```\n'
const orphans = () => document.querySelectorAll('[id^="dmermaid-"]').length

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  onchange: null,
  dispatchEvent() {
    return false
  },
}))

afterEach(() => {
  cleanup()
  document.querySelectorAll('[id^="dmermaid-"]').forEach((n) => n.remove())
  fakeMermaid.render.mockClear()
  loadFails = false
})

describe('MarkdownPreview mermaid orphan cleanup', () => {
  it('drops the orphan bomb from a failed render instead of leaving it in <body>', async () => {
    const view = render(<MarkdownPreview content={mermaidDoc(`flowchart TD\n  ${BROKEN}`)} viewportLine={1} />)
    // The render failed and mermaid appended its bomb; the fix must remove it.
    await waitFor(() => expect(fakeMermaid.render).toHaveBeenCalled())
    await waitFor(() => expect(orphans()).toBe(0))
    // The diagram cell shows yaco's inline error, not a floating bomb.
    expect(view.container.querySelector('.mermaid pre')?.textContent).toContain('Parse error')
    expect(document.body.textContent).not.toContain('Syntax error in text')
  })

  it('sanitizes the diagram and keeps its styles', async () => {
    const view = render(<MarkdownPreview content={mermaidDoc('flowchart TD')} viewportLine={1} />)
    await waitFor(() => expect(view.container.querySelector('svg')).not.toBeNull())
    expect(view.container.querySelector('svg')!.outerHTML).toBe('<svg data-ok="1"><style>a{}</style></svg>')
  })

  it('sweeps a stale orphan left by a previous pass on the next render', async () => {
    // Simulate a bomb stuck in <body> from an earlier broken edit.
    const stale = document.createElement('div')
    stale.id = 'dmermaid-stale-0'
    stale.innerHTML = '<svg aria-roledescription="error">Syntax error in text</svg>'
    document.body.appendChild(stale)
    expect(orphans()).toBe(1)

    // A subsequent render of now-valid content must clear it.
    render(<MarkdownPreview content={mermaidDoc('flowchart TD\n  A --> B')} viewportLine={1} />)
    await waitFor(() => expect(fakeMermaid.render).toHaveBeenCalled())
    await waitFor(() => expect(orphans()).toBe(0))
    expect(document.body.textContent).not.toContain('Syntax error in text')
  })

  it('keeps the preview live when the mermaid chunk fails to load', async () => {
    loadFails = true
    const view = render(<MarkdownPreview content={'first\n\n' + mermaidDoc('flowchart TD\n  A --> B')} viewportLine={1} />)
    await waitFor(() => expect(view.container.querySelector('.mermaid pre')?.textContent).toContain('Failed to fetch'))

    view.rerender(<MarkdownPreview content={'second\n\n' + mermaidDoc('flowchart TD\n  A --> B')} viewportLine={1} />)
    await waitFor(() => expect(view.container.textContent).toContain('second'))
    expect(view.container.textContent).not.toContain('first')
  })

  it('draws equal diagrams one time, and keeps them while the text changes', async () => {
    const twice = mermaidDoc('flowchart TD') + '\nmiddle\n\n' + mermaidDoc('flowchart TD')
    const view = render(<MarkdownPreview content={twice} viewportLine={1} />)
    await waitFor(() => expect(view.container.querySelectorAll('svg')).toHaveLength(2))
    view.rerender(<MarkdownPreview content={'new\n\n' + twice} viewportLine={1} />)
    await waitFor(() => expect(view.container.textContent).toContain('new'))
    expect(view.container.querySelectorAll('svg')).toHaveLength(2)
    expect(fakeMermaid.render).toHaveBeenCalledTimes(1)
  })
})
