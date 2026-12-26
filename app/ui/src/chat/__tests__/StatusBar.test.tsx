// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StatusBar } from '../StatusBar'
import type { SessionContext } from '../transcript'

afterEach(cleanup)
// jsdom has no layout: the bar has all the room, and `statusBarFit.test.ts` has the rest.
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })

const M = 1_000_000
const showChanges = vi.fn()
const show = (context: SessionContext | undefined) => {
  cleanup()
  render(<StatusBar handle="worker" context={context} isIdle onShowChanges={showChanges} onRefused={vi.fn()} />)
  return screen.getByTestId('chat-status-bar')
}
const part = (context: SessionContext | undefined, name: string) => show(context).querySelector(`[data-part="${name}"]`)
const textOf = (context: SessionContext | undefined, name: string) => part(context, name)?.textContent

describe('StatusBar', () => {
  it('leads from the place of the agent to its changes', () => {
    show({ place: { path: '/repo/wt', branch: 'task/wt' } } as SessionContext)
    screen.getByRole('button', { name: 'Show changes in wt' }).click()
    expect(showChanges).toHaveBeenCalledWith('/repo/wt')
  })

  it('says where the agent works', () => {
    const place = { path: '/work/chat-ux', branch: 'task/chat-ux' }
    expect(textOf({ place }, 'folder')).toBe('chat-ux')
    expect(textOf({ place }, 'branch')).toBe('(task/chat-ux)')
    expect(part({ place }, 'folder')!.parentElement!.title).toBe('Show the changes\n/work/chat-ux\ntask/chat-ux')
    expect(part({ place: { ...place, branch: null } }, 'branch')).toBeNull()
    expect(textOf({ place: { path: '/', branch: null } }, 'folder')).toBe('/')
  })
  it('says the model and what is left', () => {
    const context = { model: 'Opus 5.6', effort: 'medium', tokens: { used: 410_000, window: M, left: 59 } }
    expect(textOf(context, 'model')).toBe('Opus 5.6 medium')
    expect(textOf(context, 'context')).toBe('59% left (1M)')
    expect(textOf({ ...context, effort: null }, 'model')).toBe('Opus 5.6')
    expect(textOf({ tokens: { used: 90_000, window: 380_000, left: 80 } }, 'context')).toBe('80% left (380k)')
  })
  it('gives no percent without a window, and no number after a compact', () => {
    expect(textOf({ model: 'm', tokens: { used: 419_600, window: null, left: null } }, 'context')).toBe('420k used')
    expect(textOf({ model: 'm', tokens: null }, 'model')).toBe('m')
    expect(part({ model: 'm', tokens: null }, 'context')).toBeNull()
  })
  it('warns from 20% down, and more from 10%', () => {
    const level = (left: number) => part({ model: 'm', tokens: { used: 1, window: M, left } }, 'context')!.getAttribute('data-level')
    expect([21, 20, 11, 10, 0].map(level)).toEqual([null, 'low', 'low', 'urgent', 'urgent'])
  })
  it('says the mode in the words that it gets', () => {
    const mode = { text: 'bypass permissions on', tone: 'bypass' as const }
    expect(textOf({ mode }, 'mode')).toBe('bypass permissions on')
    expect(part({ mode }, 'mode')!.getAttribute('data-tone')).toBe('bypass')
    expect(part({ mode: null }, 'mode')).toBeNull()
  })
  it('a tap on the background work lists what runs, until nothing runs', () => {
    const context = { background: { shell: 1, agent: 1 }, running: [{ kind: 'shell' as const, description: 'Wait for CI', command: 'sleep 9' }, { kind: 'agent' as const }] }
    const bar = (now: SessionContext) => <StatusBar handle="worker" context={now} isIdle onShowChanges={showChanges} onRefused={vi.fn()} />
    const { rerender } = render(bar(context))
    fireEvent.click(screen.getByRole('button', { name: 'Show what runs: 1 shell, 1 agent' }))
    expect(screen.getAllByRole('listitem').map(li => li.textContent)).toEqual(['ShellWait for CIsleep 9', 'AgentIt has no description.'])
    rerender(bar({ background: {}, running: [] }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('a session that has ended shows its last values, and opens nothing', () => {
    const bar = (ended: boolean) => <StatusBar handle="worker" context={{ model: 'Opus 5.6', tokens: null, background: { shell: 1 }, running: [] }} isIdle ended={ended} onShowChanges={showChanges} onRefused={vi.fn()} />
    const { rerender } = render(bar(false))
    fireEvent.click(screen.getByRole('button', { name: 'Show what runs: 1 shell' }))
    rerender(bar(true))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getAllByRole<HTMLButtonElement>('button').map(b => [b.textContent, b.disabled])).toEqual([['Opus 5.6', true], ['1 shell', true]])
    rerender(bar(false))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('counts the background work in the words of the CLI', () => {
    expect(textOf({ background: { shell: 1, monitor: 1, agent: 2 } }, 'background')).toBe('1 shell, 1 monitor, 2 agents')
    expect(textOf({ background: { shell: 3 } }, 'background')).toBe('3 shells')
    expect(part({ background: {} }, 'background')).toBeNull()
    expect(part({ background: null }, 'background')).toBeNull()
  })
  it('stays with both rows when nothing is known', () => {
    for (const context of [undefined, {}, { model: 'gpt-6.3-astra', effort: 'medium' }]) {
      expect(show(context).querySelectorAll('[data-part]')).toHaveLength(0)
      expect(show(context).querySelectorAll('.chat-status-row')).toHaveLength(2)
    }
  })
})
