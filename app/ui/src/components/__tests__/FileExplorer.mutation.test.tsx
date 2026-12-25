// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFile, moveFile, renameFile } from '../../hooks/useApi'
import type { FileNode } from '../../types'

type TreeCallbacks = {
  onCreate: (args: { parentId: string | null; type: 'internal' | 'leaf' }) => { path: string }
  onRename: (args: { id: string; name: string }) => Promise<void>
  onMove: (args: { dragIds: string[]; parentId: string | null; index: number }) => Promise<void>
}
const { tree, toastError } = vi.hoisted(() => ({ tree: {} as TreeCallbacks, toastError: vi.fn() }))

vi.mock('react-arborist', () => ({ Tree: (props: TreeCallbacks) => { Object.assign(tree, props); return null } }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('../../hooks/useApi', async (actual) => ({
  ...await actual<typeof import('../../hooks/useApi')>(),
  renameFile: vi.fn(),
  moveFile: vi.fn(),
  createFile: vi.fn(),
}))

const { FileExplorer } = await import('../FileExplorer')

const nodes: FileNode[] = [
  { name: 'dir', path: 'dir', type: 'dir', children: [] },
  { name: 'a.txt', path: 'a.txt', type: 'file' },
  { name: 'b.txt', path: 'b.txt', type: 'file' },
]
const onFileRenamed = vi.fn()
const onSelectFile = vi.fn()
let view: ReturnType<typeof render>
const explorer = (worktree: string) => (
  <FileExplorer projectName="p" projectPath="/p" worktree={worktree} tree={nodes} gitMap={new Map()} gitFolders={new Set()}
    selectedFile={null} onSelectFile={onSelectFile} onFocusExplorer={() => {}} onFileRenamed={onFileRenamed} />
)

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 400))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  view = render(explorer('/wt/a'))
})
afterEach(cleanup)

describe('open tabs after a rename or a move', () => {
  const rename = () => act(() => tree.onRename({ id: 'a.txt', name: 'b.txt' }))
  const move = () => act(() => tree.onMove({ dragIds: ['a.txt'], parentId: 'dir', index: 0 }))

  it('keeps them and gives the reason when the server refuses', async () => {
    vi.mocked(renameFile).mockRejectedValue(new Error('target already exists'))
    vi.mocked(moveFile).mockRejectedValue(new Error('target already exists'))
    await rename()
    expect(toastError).toHaveBeenLastCalledWith('Failed to rename: target already exists', { id: undefined })
    await move()
    expect(toastError).toHaveBeenLastCalledWith('Failed to move: target already exists', { id: undefined })
    expect(onFileRenamed).not.toHaveBeenCalled()
  })

  it('retargets them when it worked', async () => {
    await rename()
    expect(onFileRenamed).toHaveBeenLastCalledWith('a.txt', 'b.txt', '/wt/a')
    await move()
    expect(onFileRenamed).toHaveBeenLastCalledWith('a.txt', 'dir/a.txt', '/wt/a')
  })
})

it('takes a name with two dots, and says why it refuses another', async () => {
  await act(() => tree.onRename({ id: 'a.txt', name: '[...slug].txt' }))
  expect(renameFile).toHaveBeenLastCalledWith('p', 'a.txt', '[...slug].txt', '/wt/a')
  let id = ''
  act(() => { id = tree.onCreate({ parentId: 'dir', type: 'leaf' }).path })
  await act(() => tree.onRename({ id, name: '[...slug]' }))
  expect(createFile).toHaveBeenLastCalledWith('p', 'dir/[...slug]', '/wt/a')

  for (const name of ['..', 'x/y']) {
    vi.clearAllMocks()
    await act(() => tree.onRename({ id: 'a.txt', name }))
    act(() => { id = tree.onCreate({ parentId: null, type: 'leaf' }).path })
    await act(() => tree.onRename({ id, name }))
    expect(toastError).toHaveBeenCalledTimes(2)
    expect(renameFile).not.toHaveBeenCalled()
    expect(createFile).not.toHaveBeenCalled()
  }
  vi.clearAllMocks()
  await act(() => tree.onRename({ id: 'a.txt', name: ' ' }))
  expect(toastError).not.toHaveBeenCalled()
})

it('a new file opens only while its worktree is on screen', async () => {
  const create = async (name: string, during: () => void) => {
    let answer = () => {}
    vi.mocked(createFile).mockReturnValue(new Promise(resolve => { answer = () => resolve() }))
    let id = ''
    act(() => { id = tree.onCreate({ parentId: null, type: 'leaf' }).path })
    let done: Promise<void>
    act(() => { done = tree.onRename({ id, name }) })
    during()
    await act(async () => { answer(); await done })
  }
  await create('here.txt', () => {})
  expect(onSelectFile).toHaveBeenLastCalledWith('here.txt')
  await create('there.txt', () => view.rerender(explorer('/wt/b')))
  expect(onSelectFile).toHaveBeenCalledTimes(1)
})
