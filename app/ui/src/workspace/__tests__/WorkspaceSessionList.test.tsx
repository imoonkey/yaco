// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionItem } from '../WorkspaceSessionList'
import type { AgentSession } from '../../types'
import type { AttentionBadge } from '../../hooks/useAttention'

afterEach(cleanup)

function makeSession(over: Partial<AgentSession> = {}): AgentSession {
  return {
    name: 'sess',
    provider: 'codex',
    status: 'idle',
    project: 'proj',
    summary: '',
    ...over,
  }
}

function baseProps() {
  return {
    isActive: false,
    onClick: vi.fn(),
    onKill: vi.fn(),
  }
}

describe('SessionItem — attention surfaces', () => {
  it('renders a rollup badge with the tier color on a collapsed parent', () => {
    const badge: AttentionBadge = { count: 3, color: 'red' }
    const { container } = render(
      <SessionItem {...baseProps()} session={makeSession({ name: 'parent' })} hasChildren collapsed rollupBadge={badge} />,
    )
    expect(screen.getByText('3')).toBeTruthy()
    // The mark says the state of the parent itself, and not that of a child.
    expect(container.querySelector('span[aria-label="idle"]')).toBeTruthy()
  })

  it('says which hidden child asks for what', () => {
    render(<SessionItem {...baseProps()} session={makeSession({ name: 'parent' })} hasChildren collapsed ask="child: Needs approval" />)
    expect(screen.getByText('child: Needs approval')).toBeTruthy()
  })

  it('marks an unread result as the turn of the user, and shows its text', () => {
    render(<SessionItem {...baseProps()} session={makeSession({ name: 'mine', summary: 'the task', notice: 'the result' })} yourTurn />)
    expect(screen.getByLabelText('Your turn')).toBeTruthy()
    expect(screen.getByText('the result')).toBeTruthy()
    expect(screen.queryByText('the task')).toBeNull()
  })

  it('shows the task and not an old notice when nothing waits', () => {
    render(<SessionItem {...baseProps()} session={makeSession({ name: 'theirs', summary: 'the task', notice: 'old' })} />)
    expect(screen.getByLabelText('idle')).toBeTruthy()
    expect(screen.getByText('the task')).toBeTruthy()
    expect(screen.queryByText('old')).toBeNull()
  })
})

describe('SessionItem — mark subtree read', () => {
  it('offers "Mark subtree read" in a parent session context menu and invokes the handler', () => {
    const onMarkSubtreeRead = vi.fn()
    const { container } = render(
      <SessionItem
        {...baseProps()}
        session={makeSession({ name: 'parent' })}
        hasChildren
        onRename={vi.fn()}
        onMarkSubtreeRead={onMarkSubtreeRead}
      />,
    )
    fireEvent.contextMenu(container.firstChild as Element)
    const item = screen.getByRole('menuitem', { name: 'Mark subtree read' })
    fireEvent.click(item)
    expect(onMarkSubtreeRead).toHaveBeenCalledTimes(1)
  })

  it('omits "Mark subtree read" for a leaf session (no children)', () => {
    const { container } = render(
      <SessionItem
        {...baseProps()}
        session={makeSession({ name: 'leaf' })}
        onRename={vi.fn()}
        onMarkSubtreeRead={vi.fn()}
      />,
    )
    fireEvent.contextMenu(container.firstChild as Element)
    expect(screen.queryByRole('menuitem', { name: 'Mark subtree read' })).toBeNull()
  })
})

describe('SessionItem — continue', () => {
  it('offers each agent provider, and says which one is the same with a fresh context', () => {
    const onContinue = vi.fn()
    const { container } = render(<SessionItem {...baseProps()} session={makeSession({ provider: 'codex' })} onContinue={onContinue} />)
    fireEvent.contextMenu(container.firstChild as Element)
    expect(screen.getAllByRole('menuitem', { name: /^Continue/ }).map(item => item.textContent)).toEqual(['Continue in Claude', 'Continue in Codex (fresh context)'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Continue in Claude' }))
    expect(onContinue).toHaveBeenCalledWith('claude')
  })

  it('has no such item without a handler, as for a shell', () => {
    const { container } = render(<SessionItem {...baseProps()} session={makeSession({ provider: 'shell' })} onOpenBeside={vi.fn()} />)
    fireEvent.contextMenu(container.firstChild as Element)
    expect(screen.queryByRole('menuitem', { name: /^Continue in/ })).toBeNull()
  })
})

describe('SessionItem — blocked', () => {
  it('a session at its usage limit says so, and when it resets', () => {
    render(<SessionItem {...baseProps()} session={makeSession({ status: 'idle', idleReason: 'limit', notice: "You've hit your weekly limit · resets Dec 26, 4pm" })} />)
    expect(screen.getByLabelText('Usage limit')).toBeTruthy()
    expect(screen.getByText('resets Dec 26, 4pm')).toBeTruthy()
  })

  it.each([['trust', 'Needs trust review'], [undefined, 'Needs you']] as const)('with the reason %s reads "%s"', (blockReason, label) => {
    render(<SessionItem {...baseProps()} session={makeSession({ status: 'blocked', blockReason })} />)
    expect(screen.getByTitle(label)).toBeTruthy()
  })
})

it('an Enter for the candidates of an IME does not end a rename', () => {
  const onRename = vi.fn()
  const { container } = render(<SessionItem {...baseProps()} session={makeSession()} onRename={onRename} />)
  fireEvent.contextMenu(container.firstChild as Element)
  fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'voi ce' } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', isComposing: true })
  expect(onRename).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
  expect(onRename).toHaveBeenCalled()
})
