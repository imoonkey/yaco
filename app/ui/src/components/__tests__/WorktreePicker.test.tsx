// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeInfo } from '../../hooks/useProjectWorktrees'
import type { AgentSession } from '../../types'
import { WorktreePicker } from '../WorktreePicker'

const { createWorktree, toast } = vi.hoisted(() => ({ createWorktree: vi.fn(), toast: Object.assign(vi.fn(), { error: vi.fn() }) }))
vi.mock('sonner', () => ({ toast }))
vi.mock('../../hooks/useApi', async (orig) => ({ ...await orig<object>(), createWorktree }))

afterEach(cleanup)

const wt = (over: Partial<WorktreeInfo>): WorktreeInfo => ({
  id: '/r/.yaco/worktrees/a', name: 'a', branch: 'task/a', head: 'abc', isPrimary: false,
  dirty: false, ahead: 0, behind: 3, ...over,
})
const at = (name: string, sessionPath: string) => ({ name, sessionPath }) as AgentSession

/** The row of one worktree, in the open list. */
function row(info: WorktreeInfo, sessions: AgentSession[] | null) {
  render(
    <WorktreePicker projectName="p"
      worktrees={[info]} activeWorktree={null} sessions={sessions}
      onSelect={() => {}} open onOpenChange={() => {}} onStart={() => {}}
    />,
  )
  return within(screen.getByRole('option'))
}

describe('WorktreePicker — merged and sessions', () => {
  it('shows "merged" when main has all commits of the branch and more', () => {
    expect(row(wt({}), []).getByText('merged')).toBeTruthy()
  })

  it.each([
    ['the branch has commits that main does not have', wt({ ahead: 1 })],
    ['the branch is even with main', wt({ behind: 0 })],
    ['it is the primary checkout', wt({ isPrimary: true })],
  ])('does not show "merged" when %s', (_why, info) => {
    expect(row(info, []).queryByText('merged')).toBeNull()
  })

  it('does not show "merged" before the sessions are known', () => {
    expect(row(wt({}), null).queryByText('merged')).toBeNull()
  })

  it('counts the sessions in the worktree, and then does not show "merged"', () => {
    const r = row(wt({}), [
      at('w-one', '/r/.yaco/worktrees/a'), at('w-two', '/r/.yaco/worktrees/a/app'),
      at('other', '/r/.yaco/worktrees/a-b'), at('root', '/r'),
    ])
    expect(r.getByTitle('Sessions: w-one, w-two').textContent).toBe('2')
    expect(r.queryByText('merged')).toBeNull()
  })

  it('shows no count on the primary checkout, which contains all worktrees', () => {
    expect(row(wt({ id: '/r', isPrimary: true }), [at('w', '/r/x')]).queryByTitle(/Sessions/)).toBeNull()
  })
})

it('starts an agent in the selected worktree', () => {
  const onStart = vi.fn()
  render(<WorktreePicker projectName="p" worktrees={[wt({})]} activeWorktree="/r/.yaco/worktrees/a" sessions={[]} onSelect={() => {}} open={false} onOpenChange={() => {}} onStart={onStart} />)
  fireEvent.click(screen.getByRole('button', { name: 'New Codex in this worktree' }))
  expect(onStart).toHaveBeenCalledWith('codex')
})

describe('New worktree', () => {
  const primary = wt({ id: '/r', isPrimary: true, branch: 'main', behind: 0 })
  const fresh = wt({ behind: 0 })
  const other = wt({ id: '/b', branch: 'task/b' })
  const answer = { id: fresh.id, reused: false }
  let project = 0

  function setup() {
    vi.clearAllMocks()
    const onSelect = vi.fn()
    const name = `project-${++project}`
    const picker = (worktrees: WorktreeInfo[], { open = true, active = null as string | null } = {}) => (
      <WorktreePicker projectName={name} worktrees={worktrees} activeWorktree={active} sessions={[]} onSelect={onSelect} open={open} onOpenChange={() => {}} onStart={() => {}} />
    )
    const view = render(picker([primary, other]))
    const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Find a worktree, or name a new one' })
    return {
      onSelect, field, unmount: view.unmount,
      create: async (value: string) => {
        fireEvent.change(field(), { target: { value } })
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })) })
      },
      show: (...args: Parameters<typeof picker>) => view.rerender(picker(...args)),
      mountAgain: (...args: Parameters<typeof picker>) => { render(picker(...args)) },
    }
  }
  /** The server answers when the test says so. */
  function hold() {
    let settle = { resolve: (_: typeof answer) => {}, reject: (_: Error) => {} }
    createWorktree.mockReturnValueOnce(new Promise((resolve, reject) => { settle = { resolve, reject } }))
    return {
      made: () => act(async () => settle.resolve(answer)),
      failed: () => act(async () => settle.reject(new Error('no commit'))),
    }
  }

  it('is selected when the list has it, and not before', async () => {
    const { onSelect, field, create, show } = setup()
    const server = hold()
    await create(' Fix the_Login ')
    fireEvent.submit(field().form!)
    expect(createWorktree.mock.calls).toEqual([[expect.any(String), 'fix-the-login']])
    await server.made()
    expect(onSelect).not.toHaveBeenCalled()
    show([primary, other, fresh])
    expect(onSelect.mock.calls).toEqual([[fresh.id]])
    expect(field().value).toBe('')
    expect(toast).not.toHaveBeenCalled()
  })

  it.each([
    ['another selection', { active: '/b' }],
    ['a close of the list', { open: false }],
  ])('does not take the selection after %s, and says that it is ready', async (_what, now) => {
    const { onSelect, create, show } = setup()
    const server = hold()
    await create('a')
    show([primary, other], now)
    await server.made()
    show([primary, other, fresh], now)
    expect(onSelect).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledExactlyOnceWith('task/a is ready')
  })

  it('says that it is an old one, and not when main moved or the provision script made a commit', async () => {
    const { create, show } = setup()
    createWorktree.mockResolvedValueOnce(answer)
    await create('a')
    show([primary, other, wt({ ahead: 1, behind: 3 })])
    expect(toast).not.toHaveBeenCalled()
    show([primary, other])
    createWorktree.mockResolvedValueOnce({ ...answer, reused: true })
    await create('a')
    show([primary, other, fresh])
    expect(toast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('task/a was there already'))
  })

  it('keeps the name and the reason of a failure over an unmount, and can try again', async () => {
    const { field, create, unmount, mountAgain } = setup()
    const server = hold()
    await create('Fix it')
    await server.failed()
    expect(toast.error).not.toHaveBeenCalled()
    unmount()
    mountAgain([primary])
    expect(screen.getByRole('alert').textContent).toBe('no commit')
    expect(field().value).toBe('Fix it')
    expect(field().readOnly).toBe(false)
    createWorktree.mockResolvedValueOnce(answer)
    await act(async () => { fireEvent.submit(field().form!) })
    expect(createWorktree).toHaveBeenCalledTimes(2)
  })

  it('goes on while the panel is away: no second create, and a failure comes as a toast', async () => {
    const { field, create, unmount, mountAgain } = setup()
    const server = hold()
    await create('a')
    unmount()
    mountAgain([primary])
    expect(field().readOnly).toBe(true)
    fireEvent.submit(field().form!)
    expect(createWorktree).toHaveBeenCalledOnce()
    cleanup()
    await server.failed()
    expect(toast.error).toHaveBeenCalledOnce()
  })

  it('leaves the field of another project free', async () => {
    const first = setup()
    const server = hold()
    await first.create('a')
    first.unmount()
    const second = setup()
    expect(second.field().readOnly).toBe(false)
    expect(second.field().value).toBe('')
    await server.made()
    second.show([primary, other, fresh])
    expect(second.onSelect).not.toHaveBeenCalled()
  })
})

describe('a project with many worktrees', () => {
  const list = [
    wt({ id: '/r', isPrimary: true, branch: 'main', behind: 0, name: 'r (primary)' }),
    wt({ id: '/w/qs1', name: 'qs1', branch: 'task/qs1-old' }),
    wt({ id: '/w/qs2', name: 'qs2', branch: 'task/qs2-open', ahead: 2 }),
    wt({ id: '/w/qs3', name: 'qs3', branch: 'release-3' }),
  ]
  const names = () => screen.queryAllByRole('option').map(option => option.title)
  const open = () => {
    const onSelect = vi.fn()
    render(<WorktreePicker projectName="many" worktrees={list} activeWorktree={null} sessions={[at('w', '/w/qs3/app')]} onSelect={onSelect} open onOpenChange={() => {}} onStart={() => {}} />)
    return { onSelect, field: screen.getByRole('textbox') }
  }

  it('lists the ones with an agent first and the merged ones last', () => {
    open()
    expect(names()).toEqual(['main', 'release-3', 'task/qs2-open', 'task/qs1-old'])
  })

  it('narrows the list by the typed text, and Enter opens the first match', () => {
    createWorktree.mockClear()
    const { onSelect, field } = open()
    fireEvent.change(field, { target: { value: 'QS2 op' } })
    expect(names()).toEqual(['task/qs2-open'])
    fireEvent.submit(field.closest('form')!)
    expect(onSelect.mock.calls).toEqual([['/w/qs2']])
    expect(createWorktree).not.toHaveBeenCalled()
    expect(names()).toHaveLength(4)
  })

  it('finds a branch whose name is not a slug, and makes no new one', () => {
    createWorktree.mockClear()
    const onSelect = vi.fn()
    render(<WorktreePicker projectName="odd" worktrees={[list[0], wt({ id: '/w/f', name: 'fix_api', branch: 'Fix_API' })]} activeWorktree={null} sessions={[]} onSelect={onSelect} open onOpenChange={() => {}} onStart={() => {}} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'fix_api' } })
    fireEvent.submit(screen.getByRole('textbox').closest('form')!)
    expect(onSelect.mock.calls).toEqual([['/w/f']])
    expect(createWorktree).not.toHaveBeenCalled()
  })

  it.each([['fix_api', '/w/typed'], ['fix-api', '/w/slug']])('opens the one with the exact name %s before one with an agent', (typed, id) => {
    const onSelect = vi.fn()
    const similar = [wt({ id: '/w/longer', name: 'fix-api-old', branch: 'task/fix-api-old' }), wt({ id: '/w/slug', name: 'fix-api', branch: 'task/fix-api' }), wt({ id: '/w/typed', name: 'fix_api', branch: 'fix_api' })]
    render(<WorktreePicker projectName="similar" worktrees={similar} activeWorktree={null} sessions={[at('w', '/w/longer'), at('v', '/w/slug')]} onSelect={onSelect} open onOpenChange={() => {}} onStart={() => {}} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: typed } })
    fireEvent.submit(screen.getByRole('textbox').closest('form')!)
    expect(onSelect.mock.calls).toEqual([[id]])
  })

  it('tells the branches task/foo and foo apart', () => {
    const onSelect = vi.fn()
    const both = [wt({ id: '/w/busy', name: 'busy', branch: 'task/foo' }), wt({ id: '/w/idle', name: 'idle', branch: 'foo' })]
    render(<WorktreePicker projectName="both" worktrees={both} activeWorktree={null} sessions={[at('w', '/w/busy')]} onSelect={onSelect} open onOpenChange={() => {}} onStart={() => {}} />)
    expect(within(screen.getByRole('listbox')).getByText('task/foo')).toBeTruthy()
    const { container, unmount } = render(<WorktreePicker projectName="both" worktrees={both} activeWorktree="/w/busy" sessions={[]} onSelect={onSelect} open={false} onOpenChange={() => {}} onStart={() => {}} />)
    expect(container.textContent).toContain('task/foo')
    unmount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'foo' } })
    fireEvent.submit(screen.getByRole('textbox').closest('form')!)
    expect(onSelect.mock.calls).toEqual([['/w/idle']])
  })

  it('makes a new one with Enter only when no name matches', async () => {
    createWorktree.mockReset().mockReturnValue(new Promise(() => {}))
    const { onSelect, field } = open()
    fireEvent.change(field, { target: { value: 'new one' } })
    await act(async () => { fireEvent.submit(field.closest('form')!) })
    expect(createWorktree.mock.calls).toEqual([['many', 'new-one']])
    expect(onSelect).not.toHaveBeenCalled()
  })
})
