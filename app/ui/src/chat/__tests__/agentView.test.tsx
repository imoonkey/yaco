// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentViewToggle } from '../AgentViewToggle'
import { hasChat, setAgentView, useAgentView } from '../agentView'

function stubViewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.startsWith('(max-width: 768px)') && width <= 768,
    addEventListener: () => {}, removeEventListener: () => {},
  }))
}

beforeEach(() => localStorage.clear())
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('useAgentView', () => {
  it.each([[390, 'chat'], [1280, 'terminal']])('at %d px the default is %s', (width, view) => {
    stubViewport(width)
    expect(renderHook(useAgentView).result.current).toBe(view)
  })
  it('ignores a stored value that is not a view', () => {
    stubViewport(1280)
    localStorage.setItem('yaco-agent-view', 'nonsense')
    expect(renderHook(useAgentView).result.current).toBe('terminal')
  })
  it('keeps the choice of the user over the default, for all panes at once', () => {
    stubViewport(390)
    const panes = [renderHook(useAgentView), renderHook(useAgentView)]
    act(() => setAgentView('terminal'))
    expect(panes.map(pane => pane.result.current)).toEqual(['terminal', 'terminal'])
    expect(localStorage.getItem('yaco-agent-view')).toBe('terminal')
  })
  it('is switched by the toggle, which names where it leads', () => {
    stubViewport(1280)
    render(<AgentViewToggle />)
    fireEvent.click(screen.getByRole('button', { name: 'Show chat' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show terminal' }))
    expect(localStorage.getItem('yaco-agent-view')).toBe('terminal')
  })
})

it('a shell and an unknown session have no chat', () => {
  expect(['claude', 'codex', 'shell', undefined].map(hasChat)).toEqual([true, true, false, false])
})
