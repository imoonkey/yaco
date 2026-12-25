// @vitest-environment jsdom
//
// Isolation characterization for ChangesPanel (T3f). Renders the panel the same
// way PanelHost will — its body inside a PanelFrame driven by the panel's
// `useHeader` hook — under a hand-built mock provider, and asserts the same
// DOM/behavior as the current inline Changes section (WorkspaceScreen's
// `changesBody` + the `changes*` header props). The panel is a pure consumer:
// git status comes from the data context, diffs open through commands.
//
// Each test uses a distinct project name so the panel-local compare store (keyed
// by project/worktree) starts at its default, keeping cases independent.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PanelFrame } from '../../PanelFrame'
import { resolvePanelTitle } from '../../panelMeta'
import { changesPanelDef } from '../ChangesPanel'
import { compareKey, setCompare } from '../../compareState'
import {
  WorkspaceEnvContext, WorkspaceDataContext,
  WorkspaceSelectionContext, WorkspaceCommandsContext,
  type WorkspaceEnv, type WorkspaceData,
  type WorkspaceSelection, type WorkspaceCommands,
} from '../../context'
import type { GitChange } from '../../../types'

// Only the compare fetch is stubbed; the rest of useApi (e.g. RefSearchDropdown's
// fetchGitRefs, which never fires while the dropdown is closed) stays real.
vi.mock('../../../hooks/useApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../hooks/useApi')>()
  return { ...actual, fetchGitCompare: vi.fn() }
})
let signalGit = () => {}
vi.mock('../../../hooks/useSSE', async (importOriginal) => {
  const { useState } = await import('react')
  return { ...await importOriginal<object>(), useSignalCount: () => { const [count, setCount] = useState(0); signalGit = () => setCount(n => n + 1); return count } }
})
import { fetchGitCompare } from '../../../hooks/useApi'
const mockedFetchGitCompare = vi.mocked(fetchGitCompare)

afterEach(cleanup)
beforeEach(() => vi.clearAllMocks())

type ChangesPanelOpts = {
  projectName: string
  activeTab?: string | null
  git?: { loading?: boolean; error?: Error; changes?: GitChange[]; stale?: boolean; noRepo?: boolean; stats?: { added: number; deleted: number } }
}

// Build the panel tree (a stable structure across calls, so re-rendering with a
// different projectName updates env in place — a key change, not a remount).
function buildChangesTree(opts: ChangesPanelOpts) {
  const env = {
    project: { name: opts.projectName, path: `/${opts.projectName}`, worktree: null, effectivePath: `/${opts.projectName}` },
    viewport: { isMobile: false, isLandscape: false, isTouch: false },
  } as unknown as WorkspaceEnv

  const refresh = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const data = {
    git: {
      changes: opts.git?.changes ?? [],
      stale: opts.git?.stale ?? false,
      noRepo: opts.git?.noRepo,
      stats: opts.git?.stats,
      loading: opts.git?.loading ?? false,
      error: opts.git?.error ?? null,
      refresh,
    },
  } as unknown as WorkspaceData

  const selection = { activeTab: opts.activeTab ?? null } as unknown as WorkspaceSelection

  const commands = {
    openDiff: vi.fn(),
    openDiffTabId: vi.fn(),
    expandFolderInFiles: vi.fn(),
  } as unknown as WorkspaceCommands

  const Body = changesPanelDef.Component
  const element = (
    <WorkspaceEnvContext.Provider value={env}>
      <WorkspaceDataContext.Provider value={data}>
        <WorkspaceCommandsContext.Provider value={commands}>
          <WorkspaceSelectionContext.Provider value={selection}>
            <PanelFrame
              chrome={changesPanelDef.chrome}
              title={resolvePanelTitle(changesPanelDef.title, env)}
              useHeader={changesPanelDef.useHeader}
            >
              <Body />
            </PanelFrame>
          </WorkspaceSelectionContext.Provider>
        </WorkspaceCommandsContext.Provider>
      </WorkspaceDataContext.Provider>
    </WorkspaceEnvContext.Provider>
  )
  return { element, commands, refresh }
}

function renderChangesPanel(opts: ChangesPanelOpts) {
  const { element, commands, refresh } = buildChangesTree(opts)
  return { ...render(element), commands, refresh }
}

describe('changesPanelDef — definition', () => {
  it('is the framed Changes panel that docks under browse', () => {
    expect(changesPanelDef.id).toBe('changes')
    expect(changesPanelDef.chrome).toBe('framed')
    expect(changesPanelDef.mobileDock).toBe('browse')
    expect(changesPanelDef.useHeader).toBeTypeOf('function')
  })
})

describe('ChangesPanel — working-tree mode (DOM parity with the inline changesBody)', () => {
  it('renders the empty state and a plain "Changes" header when the tree is clean', () => {
    renderChangesPanel({ projectName: 'empty' })
    expect(screen.getByText('Changes')).toBeTruthy()
    expect(screen.getByText('No changes')).toBeTruthy()
    expect(screen.getByText('Working tree is clean')).toBeTruthy()
  })

  it('does not call the tree clean before the first answer or after a failed one', () => {
    renderChangesPanel({ projectName: 'loading', git: { loading: true } })
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
    expect(screen.queryByText('Working tree is clean')).toBeNull()
    for (const git of [{ error: new Error('offline') }, { stale: true }]) {
      cleanup()
      renderChangesPanel({ projectName: 'failed', git })
      expect(screen.getByText('Cannot read the changes')).toBeTruthy()
      expect(screen.queryByText('Working tree is clean')).toBeNull()
    }
  })

  it('says that the project has no git repository', () => {
    renderChangesPanel({ projectName: 'plain', git: { noRepo: true } })
    expect(screen.getByText('Changes')).toBeTruthy()
    expect(screen.getByText('Not a git repository')).toBeTruthy()
  })

  it('renders a row per change with the stale title, count badge, and +/- stats', () => {
    renderChangesPanel({
      projectName: 'list',
      git: {
        changes: [{ path: 'src/a.ts', status: 'M' }, { path: 'src/b.ts', status: 'A' }],
        stale: true,
        stats: { added: 5, deleted: 2 },
      },
    })
    expect(screen.getByText('Changes (stale)')).toBeTruthy() // useHeader overrides the static title
    expect(screen.getByText('a.ts')).toBeTruthy()
    expect(screen.getByText('b.ts')).toBeTruthy()
    expect(screen.getByText('2')).toBeTruthy()  // badge = change count
    expect(screen.getByText('+5')).toBeTruthy() // stats
    expect(screen.getByText('-2')).toBeTruthy()
    expect(screen.queryByText('No changes')).toBeNull()
  })

  it('opens the diff of a file with a click anywhere on its row, and reveals a directory', () => {
    const { commands } = renderChangesPanel({
      projectName: 'click',
      git: { changes: [{ path: 'src/a.ts', status: 'M', from: 'src/old.ts' }, { path: 'root/sub/', status: 'A' }] },
    })
    for (const part of ['a.ts', 'src']) fireEvent.click(screen.getByText(part))
    expect(vi.mocked(commands.openDiff).mock.calls).toEqual([['src/a.ts', { preview: true }], ['src/a.ts', { preview: true }]])
    expect(screen.getByTitle(/Renamed from src\/old\.ts/)).toBeTruthy()
    fireEvent.click(screen.getByText('sub'))
    expect(commands.expandFolderInFiles).toHaveBeenCalledWith('root/sub')
  })

  it('opens a file change as a pinned diff on row double-click', () => {
    const { commands } = renderChangesPanel({
      projectName: 'dblclick',
      git: { changes: [{ path: 'src/a.ts', status: 'M' }] },
    })

    fireEvent.doubleClick(screen.getByText('a.ts'))

    expect(commands.openDiff).toHaveBeenCalledWith('src/a.ts', { preview: false })
  })
})

describe('ChangesPanel — compare mode (self-contained refs + fetch + diff-by-tab-id)', () => {
  it('toggles compare on, shows the ref picker, fetches the diff, and opens files by tab id', async () => {
    mockedFetchGitCompare.mockResolvedValue({ base: 'main', files: [{ path: 'src/x.ts', status: 'M' }], stats: { added: 3, deleted: 1 }, commits: [] })
    const { commands } = renderChangesPanel({ projectName: 'compare' })

    const toggle = screen.getByRole('button', { name: 'Compare refs' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)

    // Header switches to the Compare title; the ref picker shows base/head; the
    // toggle exits compare.
    expect(screen.getByText('Compare')).toBeTruthy()
    expect(screen.getByText('main')).toBeTruthy()
    expect(screen.getByText('Working Tree')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Exit compare mode' })).toBeTruthy()

    // The compare fetch resolves into a listed file + count badge + stats.
    expect(await screen.findByText('x.ts')).toBeTruthy()
    expect(mockedFetchGitCompare).toHaveBeenCalledWith('compare', null, 'Working Tree', null)
    expect(screen.getByText('1')).toBeTruthy()  // badge = compare file count
    expect(screen.getByText('+3')).toBeTruthy()
    expect(screen.getByText('-1')).toBeTruthy()

    // Activating a compare row opens its self-describing diff tab id.
    fireEvent.click(screen.getByText('x.ts'))
    expect(commands.openDiffTabId).toHaveBeenCalledWith('diff:src/x.ts?base=main&compare=Working%20Tree', { preview: true })
    expect(commands.openDiff).not.toHaveBeenCalled()

    fireEvent.doubleClick(screen.getByText('x.ts'))
    expect(commands.openDiffTabId).toHaveBeenCalledWith('diff:src/x.ts?base=main&compare=Working%20Tree', { preview: false })
  })

  it('loads the comparison again at a git signal, also when the git status stays equal', async () => {
    mockedFetchGitCompare.mockResolvedValue({ base: 'master', files: [], stats: { added: 0, deleted: 0 }, commits: [] })
    renderChangesPanel({ projectName: 'merged' })
    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    expect(await screen.findByText('Working Tree changed nothing since master')).toBeTruthy()
    mockedFetchGitCompare.mockResolvedValue({ base: 'master', files: [{ path: 'merged.ts', status: 'A' }], stats: { added: 1, deleted: 0 }, commits: [] })
    act(() => signalGit())
    fireEvent.click(await screen.findByText('merged.ts'))
  })

  it('drops the answer of a Refresh for refs that are no longer selected', async () => {
    const none = { base: 'main', files: [], stats: { added: 0, deleted: 0 }, commits: [] }
    mockedFetchGitCompare.mockResolvedValue(none)
    renderChangesPanel({ projectName: 'late' })
    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    await screen.findByText('Working Tree changed nothing since main')
    let answer = (_: typeof none) => {}
    mockedFetchGitCompare.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
    fireEvent.click(screen.getByRole('button', { name: /^Refresh/ }))
    act(() => setCompare(compareKey('late', null), { head: 'v2' }))
    await screen.findByText('v2 changed nothing since main')
    await act(async () => answer(none))
    expect(screen.getByText('v2 changed nothing since main')).toBeTruthy()
  })

  it('shows one commit with one click, goes back with one, and leaves a commit that the branch lost', async () => {
    const stats = { added: 1, deleted: 0 }
    const commits = [{ hash: 'bbb', subject: 'second' }, { hash: 'aaa', subject: 'first' }]
    let ofBranch = commits
    mockedFetchGitCompare.mockImplementation(async (_, base, head) => (head === 'Working Tree'
      ? { base: 'main', files: [{ path: 'one.ts', status: 'A' }, { path: 'two.ts', status: 'A' }], stats, commits: ofBranch }
      : { base: base!, files: [{ path: 'one.ts', status: 'A' }], stats, commits: [commits[1]] }))
    const { commands } = renderChangesPanel({ projectName: 'commits' })
    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    fireEvent.click(await screen.findByRole('button', { name: 'first' }))
    expect(screen.queryByText('two.ts')).toBeNull()
    fireEvent.click(await screen.findByText('one.ts'))
    expect(commands.openDiffTabId).toHaveBeenCalledWith('diff:one.ts?base=aaa%5E&compare=aaa', { preview: true })
    expect(screen.getByRole('button', { name: 'second' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.getByText('two.ts')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'first' }))
    await waitFor(() => expect(screen.queryByText('two.ts')).toBeNull())
    ofBranch = [{ hash: 'ccc', subject: 'amended' }]
    act(() => signalGit())
    expect(await screen.findByText('two.ts')).toBeTruthy()
    // The commits of the old refs go at once, before the answer for the new ones.
    fireEvent.click(screen.getByRole('button', { name: '1 commit' }))
    fireEvent.click(screen.getByRole('button', { name: 'amended' }))
    mockedFetchGitCompare.mockImplementation(() => new Promise(() => {}))
    act(() => setCompare(compareKey('commits', null), { base: 'dev', commit: null }))
    expect(screen.queryByRole('button', { name: '1 commit' })).toBeNull()
    expect(screen.queryByText('one.ts')).toBeNull()
  })

  it('folds one commit, and Refresh loads a commit again after an error', async () => {
    const stats = { added: 1, deleted: 0 }
    let fails = true
    mockedFetchGitCompare.mockImplementation(async (_, base, head) => {
      if (head !== 'Working Tree' && fails) throw new Error('too slow')
      return { base: base ?? 'main', files: [{ path: 'one.ts', status: 'A' }], stats, commits: [{ hash: 'ccc', subject: 'amended' }] }
    })
    renderChangesPanel({ projectName: 'one-commit' })
    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    expect(await screen.findByText('one.ts')).toBeTruthy()
    // One commit needs no list, until the user asks.
    expect(screen.queryByRole('button', { name: 'amended' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '1 commit' }))
    fireEvent.click(screen.getByRole('button', { name: 'amended' }))
    expect((await screen.findByRole('alert')).textContent).toContain('too slow')
    fails = false
    fireEvent.click(screen.getByTitle('Refresh compare'))
    expect(await screen.findByText('one.ts')).toBeTruthy()
  })

  it('a request for a commit that fails late leaves the files of a later one', async () => {
    const answer = (path: string) => ({ base: 'main', files: [{ path, status: 'A' as const }], stats: { added: 1, deleted: 0 }, commits: [{ hash: 'bbb', subject: 'second' }, { hash: 'aaa', subject: 'first' }] })
    mockedFetchGitCompare.mockImplementation(async (_, _base, head) => answer(`${head}.ts`))
    renderChangesPanel({ projectName: 'late-failure' })
    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    let fail = () => {}
    const first = await screen.findByRole('button', { name: 'first' })
    mockedFetchGitCompare.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('gone')) }))
    fireEvent.click(first)
    fireEvent.click(screen.getByRole('button', { name: 'second' }))
    expect(await screen.findByText('bbb.ts')).toBeTruthy()
    fireEvent.click(first)
    expect(await screen.findByText('aaa.ts')).toBeTruthy()
    await act(async () => fail())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('aaa.ts')).toBeTruthy()
  })

  it('a late Refresh of one commit leaves the next one on the screen', async () => {
    const answer = (path: string) => ({ base: 'main', files: [{ path, status: 'A' as const }], stats: { added: 1, deleted: 0 }, commits: [{ hash: 'bbb', subject: 'second' }, { hash: 'aaa', subject: 'first' }] })
    mockedFetchGitCompare.mockImplementation(async (_, _base, head) => answer(`${head}.ts`))
    renderChangesPanel({ projectName: 'late-refresh' })
    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    fireEvent.click(await screen.findByRole('button', { name: 'first' }))
    expect(await screen.findByText('aaa.ts')).toBeTruthy()
    let finish = () => {}
    mockedFetchGitCompare.mockImplementation((_, _base, head) => (
      head === 'aaa' ? new Promise(resolve => { finish = () => resolve(answer('aaa.ts')) }) : Promise.resolve(answer(`${head}.ts`))))
    fireEvent.click(screen.getByTitle('Refresh compare'))
    fireEvent.click(screen.getByRole('button', { name: 'second' }))
    expect(await screen.findByText('bbb.ts')).toBeTruthy()
    await act(async () => finish())
    expect(screen.getByText('bbb.ts')).toBeTruthy()
  })

  it('shows "No differences" when nothing changed', async () => {
    mockedFetchGitCompare.mockResolvedValue({ base: 'main', files: [], stats: { added: 0, deleted: 0 }, commits: [] })
    renderChangesPanel({ projectName: 'identical' })

    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    expect(await screen.findByText('No differences')).toBeTruthy()
    expect(screen.getByText('Working Tree changed nothing since main')).toBeTruthy()
  })

  // H1 regression: the compare store survives the panel staying mounted, so it
  // must reset when the active (project, worktree) key changes — including a
  // round-trip A → B → A that must not resurrect A's stale compare state.
  it('resets compare mode/refs/result when the (project, worktree) key changes', async () => {
    mockedFetchGitCompare.mockResolvedValue({ base: 'main', files: [{ path: 'src/x.ts', status: 'M' }], stats: { added: 3, deleted: 1 }, commits: [] })
    const { rerender } = render(buildChangesTree({ projectName: 'switch-a' }).element)

    // Enter compare on A, then swap the refs so base/head are non-default.
    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    expect(await screen.findByText('x.ts')).toBeTruthy()
    await waitFor(() => expect(mockedFetchGitCompare).toHaveBeenLastCalledWith('switch-a', null, 'Working Tree', null))
    fireEvent.click(screen.getByRole('button', { name: 'Swap base and compare' }))
    await waitFor(() => expect(mockedFetchGitCompare).toHaveBeenLastCalledWith('switch-a', 'Working Tree', 'main', null))

    // Switch to B: compare is reset (working-tree mode, plain title, no diff).
    rerender(buildChangesTree({ projectName: 'switch-b' }).element)
    expect(screen.queryByText('Compare')).toBeNull()
    expect(screen.getByText('Changes')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Compare refs' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByText('x.ts')).toBeNull()

    // Round-trip back to A: still reset — the stale slot was discarded, not kept.
    rerender(buildChangesTree({ projectName: 'switch-a' }).element)
    expect(screen.queryByText('Compare')).toBeNull()
    expect(screen.getByRole('button', { name: 'Compare refs' }).getAttribute('aria-pressed')).toBe('false')

    // Re-entering compare on A starts from default refs (main/Working Tree), proving
    // base/head/result were reset rather than restored to the swapped pair.
    mockedFetchGitCompare.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
    await waitFor(() => expect(mockedFetchGitCompare).toHaveBeenLastCalledWith('switch-a', null, 'Working Tree', null))
  })
})

it('a compare that fails does not say that the refs are identical', async () => {
  mockedFetchGitCompare.mockRejectedValue(new Error('unknown ref main'))
  renderChangesPanel({ projectName: 'p-compare-fails' })
  fireEvent.click(screen.getByRole('button', { name: 'Compare refs' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('unknown ref main'))
  expect(screen.queryByText(/changed nothing/)).toBeNull()
})
