// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionItem } from '../WorkspaceSessionList'
import { matchAgentSessions } from '../sessionSearch'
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

  it('is quiet while its parent has the request', () => {
    render(<SessionItem {...baseProps()} session={makeSession({ status: 'blocked', blockReason: 'permission' })} withParent />)
    expect(screen.getByText('Asked its parent').style.color).toBe('var(--sol-text-faint)')
    expect(screen.queryByText('Needs approval')).toBeNull()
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
  expect(onRename).toHaveBeenCalledWith('voi-ce')
})

describe('SessionItem — a name that yaco made', () => {
  const made = 'claude-gritty-smooth-cipher-f14837'
  const texts = (name: string, over: Partial<AgentSession> = {}, extra = {}) =>
    render(<SessionItem {...baseProps()} session={makeSession({ name, summary: 'fix the parser', ...(name === made && { isNameMade: true }), ...over })} {...extra} />).container.querySelector('.session-row')!.textContent!

  it('stands after the task, and the task stands once', () => {
    expect(texts(made)).toMatch(/^fix the parserclaude-gritty/)
    expect(texts(made).match(/fix the parser/g)).toHaveLength(1)
    expect(texts(made, { status: 'blocked', blockReason: 'permission', notice: 'Bash: ls' }, { lines: 2 })).toMatch(/^fix the parser.*Needs approvalBash: ls/)
  })
  it('stands first without a task, and so does each other name', () => {
    expect(texts(made, { summary: '' })).toMatch(/^claude-gritty/)
    expect(texts('review-the-chat-day-251226')).toMatch(/^review-the-chat/)
  })
  it('is what a rename starts with, and the name of its buttons', () => {
    const { container } = render(<SessionItem {...baseProps()} session={makeSession({ name: made, isNameMade: true, summary: 'fix the parser' })} onRename={vi.fn()} />)
    expect(screen.getByRole('button', { name: `Kill session ${made}` })).toBeTruthy()
    fireEvent.contextMenu(container.firstChild as Element)
    fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }))
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe(made)
  })
})

describe('SessionItem — the worktree', () => {
  const row = (over: Partial<AgentSession>, extra = {}) => render(<SessionItem {...baseProps()} session={makeSession({ summary: 'the task', ...over })} {...extra} />).container
  const meta = (container: HTMLElement) => container.querySelector('.session-meta')!

  for (const lines of [1, 2] as const) {
    it(`stands with its name in front of the provider, in a row of ${lines}`, () => {
      const container = row({ name: 'other', worktree: 'agent-flow' }, { lines })
      const mark = within(meta(container) as HTMLElement).getByTitle('agent-flow')
      expect(mark.textContent).toBe('agent-flow')
      expect(mark.lastElementChild!.getAttribute('aria-label')).toBe('worktree agent-flow')
      expect(mark.nextElementSibling!.querySelector('svg, img')).toBeTruthy()
      expect(container.textContent!.match(/agent-flow/g)).toHaveLength(1)
    })
  }

  it('is only the icon when the session name says it', () => {
    const container = row({ name: 'w-agent-flow', worktree: 'agent-flow' })
    expect(within(meta(container) as HTMLElement).getByTitle('agent-flow').textContent).toBe('')
    expect(screen.getByLabelText('worktree agent-flow')).toBeTruthy()
  })

  it('has no mark without a worktree', () => {
    expect(row({}).querySelector('[aria-label^="worktree"]')).toBeNull()
  })

  const found = (over: Partial<AgentSession>, query: string) => {
    const session = makeSession(over)
    return row(over, { searchMatch: matchAgentSessions([session], query)[0]!.match })
  }

  it('shows a search hit in its name at the same place, in the first characters', () => {
    const early = within(meta(found({ name: 'other', worktree: 'agent-flow' }, 'gent')) as HTMLElement).getByTitle('agent-flow')
    expect(early.textContent).toBe('agent-flow')
    expect(early.querySelector('.font-semibold')!.textContent).toBe('gent')
    cleanup()
    const long = 'a-very-long-worktree-name-of-pills'
    const late = within(meta(found({ name: 'other', worktree: long }, 'pills')) as HTMLElement).getByTitle(long)
    expect(late.textContent).toBe('…f-pills')
    expect(late.querySelector('.font-semibold')!.textContent).toBe('pills')
  })

  it('leaves the search hit to the session name that says it', () => {
    const container = found({ name: 'w-agent-flow', worktree: 'agent-flow' }, 'flow')
    expect(within(meta(container) as HTMLElement).getByTitle('agent-flow').textContent).toBe('')
    expect(screen.getByTitle('w-agent-flow').querySelector('.text-\\[var\\(--sol-blue\\)\\]')!.textContent).toBe('flow')
  })
})
