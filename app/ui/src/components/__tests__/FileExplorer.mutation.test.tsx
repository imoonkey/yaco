// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFile, deleteFile, moveFile, renameFile, restoreFile, revealInFinder } from '../../hooks/useApi'
import { ApiError } from '../../lib/apiError'
import type { FileNode } from '../../types'

type TreeCallbacks = {
  onToggle: (id: string) => void
  initialOpenState: Record<string, boolean>
  data: FileNode[]
  onRename: (args: { id: string; name: string }) => Promise<void>
  onMove: (args: { dragIds: string[]; parentId: string | null; index: number }) => Promise<void>
}
const opened = vi.hoisted(() => new Set<string>())
const { tree, api, toastError, toastMessage, writeTextToClipboard } = vi.hoisted(() => ({ writeTextToClipboard: vi.fn(), tree: {} as TreeCallbacks, api: {} as Record<string, unknown>, toastError: vi.fn(), toastMessage: vi.fn() }))

vi.mock('react-arborist', async () => {
  const { useImperativeHandle } = await import('react')
  return {
    Tree: (props: TreeCallbacks & { ref: React.Ref<unknown> }) => {
      Object.assign(tree, props)
      useImperativeHandle(props.ref, () => Object.assign(api, { get: () => ({ isOpen: true, edit: () => {} }), isOpen: (id: string) => opened.has(id), closeAll: () => {}, open: () => {}, edit: () => {} }))
      return (tree as unknown as { row?: React.ReactNode }).row ?? null
    },
  }
})
vi.mock('sonner', () => ({ toast: { error: toastError, message: toastMessage } }))
vi.mock('../../hooks/useApi', async (actual) => ({
  ...await actual<typeof import('../../hooks/useApi')>(),
  renameFile: vi.fn(),
  moveFile: vi.fn(),
  createFile: vi.fn(),
  deleteFile: vi.fn(),
  revealInFinder: vi.fn(),
  restoreFile: vi.fn(),
}))
vi.mock('../../lib/clipboard', () => ({ writeTextToClipboard }))

const { FileExplorer } = await import('../FileExplorer')
const handle = createRef<import('../FileExplorer').FileExplorerHandle>()

const nodes: FileNode[] = [
  { name: 'dir', path: 'dir', type: 'dir', children: [] },
  { name: 'a.txt', path: 'a.txt', type: 'file' },
  { name: 'b.txt', path: 'b.txt', type: 'file' },
]
const onFileRenamed = vi.fn()
const onSelectFile = vi.fn()
const onFileDeleted = vi.fn()
const onExpandDir = vi.fn()
const patchTree = vi.fn()
const refreshTree = vi.fn()
const paths = (list: FileNode[]): string[] => list.flatMap(n => [n.path, ...paths(n.children ?? [])])
/** Opens the input for a new file, and gives the id of its row. */
const startFile = (parent?: string): string => {
  act(() => handle.current!.createFile(parent))
  return paths(tree.data).find(path => path.includes('\0'))!
}
let view: ReturnType<typeof render>
const explorer = (worktree: string) => (
  <FileExplorer ref={handle} projectName="p" projectPath="/p" worktree={worktree} tree={nodes} gitMap={new Map()} gitFolders={new Set()}
    selectedFile={null} onSelectFile={onSelectFile} onFocusExplorer={() => {}} onFileRenamed={onFileRenamed} onFileDeleted={onFileDeleted}
    onExpandDir={onExpandDir} patchTree={patchTree} refreshTree={refreshTree} />
)

beforeEach(() => {
  opened.clear()
  vi.resetAllMocks()
  Object.assign(tree, { row: null })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 400))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  view = render(explorer('/wt/a'))
})
afterEach(cleanup)

it('a tree that mounts again has the open folders of its own checkout', () => {
  const toggle = (id: string, isOpen: boolean) => {
    if (isOpen) opened.add(id); else opened.delete(id)
    act(() => tree.onToggle(id))
  }
  toggle('dir', true)
  toggle('other', true)
  toggle('other', false)
  cleanup()
  render(explorer('/wt/b'))
  expect(tree.initialOpenState).toEqual({})
  cleanup()
  render(explorer('/wt/a'))
  expect(tree.initialOpenState).toEqual({ dir: true })
  act(() => handle.current!.collapseAll())
  cleanup()
  render(explorer('/wt/a'))
  expect(tree.initialOpenState).toEqual({})
})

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
  id = startFile('dir')
  await act(() => tree.onRename({ id, name: '[...slug]' }))
  expect(createFile).toHaveBeenLastCalledWith('p', 'dir/[...slug]', '/wt/a')

  for (const name of ['..', 'x/y']) {
    vi.clearAllMocks()
    await act(() => tree.onRename({ id: 'a.txt', name }))
    id = startFile()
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
    const id = startFile()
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

it('a new file has its row in the right place before the disk is read again', async () => {
  const id = startFile()
  await act(() => tree.onRename({ id, name: 'aa.txt' }))
  const after = patchTree.mock.lastCall![0](nodes) as FileNode[]
  expect(paths(after)).toEqual(['dir', 'a.txt', 'aa.txt', 'b.txt'])
})

it('moves a file to the root, and what is in a moved folder only with that folder', async () => {
  await act(() => tree.onMove({ dragIds: ['dir', 'dir/c.txt', 'b.txt'], parentId: 'other', index: 0 }))
  expect(vi.mocked(moveFile).mock.calls.map(([, source]) => source)).toEqual(['dir', 'b.txt'])
  vi.mocked(moveFile).mockClear()
  await act(() => tree.onMove({ dragIds: ['dir/c.txt', 'b.txt'], parentId: null, index: 0 }))
  expect(vi.mocked(moveFile).mock.calls).toEqual([['p', 'dir/c.txt', '', '/wt/a']])
  expect(onFileRenamed).toHaveBeenLastCalledWith('dir/c.txt', 'c.txt', '/wt/a')
})

describe('the tree before the disk is read again', () => {
  const nested: FileNode[] = [
    { name: 'dir', path: 'dir', type: 'dir', children: [
      { name: 'sub', path: 'dir/sub', type: 'dir', children: [{ name: 'dir', path: 'dir/sub/dir', type: 'file', gitignored: true }] },
      { name: 'empty', path: 'dir/empty', type: 'dir' },
    ] },
    { name: 'z.txt', path: 'z.txt', type: 'file' },
  ]
  const after = () => patchTree.mock.lastCall![0](nested) as FileNode[]

  it('a renamed folder takes all that is in it along', async () => {
    await act(() => tree.onRename({ id: 'dir', name: 'new' }))
    expect(paths(after())).toEqual(['new', 'new/sub', 'new/sub/dir', 'new/empty', 'z.txt'])
    expect(after()[0].name).toBe('new')
    await act(() => tree.onRename({ id: 'dir/sub/dir', name: 'x' }))
    expect(after()[0].children![0].children).toEqual([{ name: 'x', path: 'dir/sub/x', type: 'file', gitignored: true }])
  })

  it('a moved folder too, and a path that is not in the tree changes nothing', async () => {
    await act(() => tree.onMove({ dragIds: ['dir/sub'], parentId: null, index: 0 }))
    expect(paths(after())).toEqual(['dir', 'dir/empty', 'sub', 'sub/dir', 'z.txt'])
    await act(() => tree.onMove({ dragIds: ['z.txt'], parentId: 'dir/empty', index: 0 }))
    expect(paths(after())).toEqual(['dir', 'dir/sub', 'dir/sub/dir', 'dir/empty', 'dir/empty/z.txt'])
    await act(() => tree.onMove({ dragIds: ['dir/gone.txt'], parentId: null, index: 0 }))
    expect(paths(after())).toEqual(paths(nested))
    expect(patchTree.mock.lastCall![0](null)).toBeNull()
  })

  it('a deleted folder goes with all that is in it', async () => {
    vi.mocked(deleteFile).mockResolvedValue({ undo: 'id-1' })
    Object.assign(api, { selectedNodes: [{ id: 'dir/sub' }] })
    await act(async () => { fireEvent.keyDown(view.container.firstElementChild!, { key: 'Delete' }) })
    expect(paths(after())).toEqual(['dir', 'dir/empty', 'z.txt'])
  })
})

describe('the row of a file', () => {
  const row = async (data: FileNode) => {
    const { FileNodeRenderer } = await import('../fileExplorerNode')
    const node = { data, id: data.path, isSelected: false, isEditing: false, isOpen: false, select: vi.fn(), focus: vi.fn(), toggle: vi.fn(), edit: vi.fn() }
    Object.assign(tree, { row: <FileNodeRenderer {...{ node, style: {} } as unknown as React.ComponentProps<typeof FileNodeRenderer>} /> })
    view.rerender(explorer('/wt/a'))
    return node
  }
  const label = (name: string) => screen.getByText(name)

  it('opens with a double click, and a folder does not', async () => {
    await row(nodes[1])
    fireEvent.doubleClick(label('a.txt'))
    expect(onSelectFile).toHaveBeenCalledWith('a.txt')
    onSelectFile.mockClear()
    await row(nodes[0])
    fireEvent.doubleClick(label('dir'))
    expect(onSelectFile).not.toHaveBeenCalled()
  })

  it('has a menu that copies its paths, shows it in the file manager and closes', async () => {
    await row(nodes[1])
    const choose = (item: string) => {
      fireEvent.contextMenu(label('a.txt'))
      fireEvent.click(screen.getByText(item))
      expect(screen.getByRole('menu').hasAttribute('data-exiting')).toBe(true)
    }
    choose('Copy Relative Path')
    expect(writeTextToClipboard).toHaveBeenLastCalledWith('a.txt')
    choose('Copy Absolute Path')
    expect(writeTextToClipboard).toHaveBeenLastCalledWith('/wt/a/a.txt')
    choose('Reveal in Finder')
    expect(revealInFinder).toHaveBeenCalledWith('p', 'a.txt', '/wt/a')
  })
})

it('a folder that opens with the keyboard loads its files', () => {
  opened.add('dir')
  act(() => tree.onToggle('dir'))
  expect(onExpandDir).toHaveBeenCalledWith('dir')
})

describe('Delete', () => {
  const select = (...ids: string[]) => Object.assign(api, { selectedNodes: ids.map(id => ({ id })) })
  const pressDelete = () => act(async () => { fireEvent.keyDown(view.container.firstElementChild!, { key: 'Delete' }) })
  const clickUndo = () => act(async () => { toastMessage.mock.lastCall![1].action.onClick() })
  const noTrash = (folder: boolean) => new ApiError(409, { error: 'it cannot go to the trash', noTrash: true, folder, entry: 'entry of it' })

  it('does not ask, takes a folder one time with what is in it, and offers Undo', async () => {
    vi.mocked(deleteFile).mockResolvedValue({ undo: 'id-1' })
    select('dir', 'dir/c.txt')
    await pressDelete()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(vi.mocked(deleteFile).mock.calls).toEqual([['p', 'dir', '/wt/a', undefined]])
    expect(onFileDeleted).toHaveBeenCalledWith('dir', '/wt/a')
    expect(toastMessage.mock.lastCall![0]).toBe('Moved “dir” to the trash')
    view.rerender(explorer('/wt/b'))
    await clickUndo()
    expect(vi.mocked(restoreFile).mock.calls).toEqual([['p', 'id-1', '/wt/a']])
  })

  it('takes the highlighted rows, not the one with the focus, with one Undo for all', async () => {
    vi.mocked(deleteFile).mockImplementation(async (_, path) => ({ undo: `id of ${path}` }))
    Object.assign(api, { focusedNode: { id: 'dir' }, selectedIds: new Set(['a.txt', 'b.txt', 'closed/x.txt']) })
    select('a.txt', 'b.txt')
    await pressDelete()
    expect(toastMessage).toHaveBeenCalledTimes(1)
    expect(toastMessage.mock.lastCall![0]).toBe('Moved 2 items to the trash')
    vi.mocked(restoreFile).mockRejectedValueOnce(new Error('a new one has its place'))
    await clickUndo()
    expect(vi.mocked(restoreFile).mock.calls.map(([, id]) => id)).toEqual(['id of a.txt', 'id of b.txt'])
    expect(toastError.mock.lastCall![0]).toBe('Failed to undo the delete of a.txt: a new one has its place')
  })

  it('asks only for what cannot go to the trash, and says that it cannot be undone', async () => {
    vi.mocked(deleteFile).mockImplementation(async (_, path) => {
      if (path === 'dir') throw noTrash(true)
      return { undo: 'id' }
    })
    select('dir', 'a.txt')
    await pressDelete()
    expect(toastMessage.mock.lastCall![0]).toBe('Moved “a.txt” to the trash')
    expect(toastError).not.toHaveBeenCalled()
    expect(refreshTree).toHaveBeenCalled()
    expect(screen.getByText('Delete the folder “dir” with all in it?')).toBeTruthy()
    expect(screen.getByText('It cannot go to the trash, so this cannot be undone.')).toBeTruthy()
    vi.mocked(deleteFile).mockReset().mockResolvedValue({})
    await act(async () => { fireEvent.click(screen.getByText('Delete')) })
    expect(vi.mocked(deleteFile).mock.calls).toEqual([['p', 'dir', '/wt/a', 'entry of it']])
    expect(toastMessage).toHaveBeenCalledTimes(1)
  })

  it('does not ask in another worktree than the one of the delete', async () => {
    let answer = () => {}
    vi.mocked(deleteFile).mockRejectedValueOnce(noTrash(false)).mockReturnValueOnce(new Promise(resolve => { answer = () => resolve({ undo: 'id' }) }))
    select('a.txt', 'b.txt')
    await pressDelete()
    view.rerender(explorer('/wt/b'))
    await act(async () => { answer() })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(toastError.mock.lastCall![0]).toContain('Failed to delete 1 of 2 items')
  })
})

it('F2 renames the highlighted row', () => {
  const edit = vi.fn()
  Object.assign(api, { focusedNode: { id: 'b.txt' }, selectedNodes: [{ id: 'a.txt' }], get: (id: string) => id === 'a.txt' && { edit } })
  fireEvent.keyDown(view.container.firstElementChild!, { key: 'F2' })
  expect(edit).toHaveBeenCalled()
})

it('the tree has the size of its pane, also when the pane gets it later or changes it', () => {
  cleanup()
  const observers: { report: () => void; disconnect: ReturnType<typeof vi.fn> }[] = []
  vi.stubGlobal('ResizeObserver', class {
    disconnect = vi.fn()
    report: () => void
    constructor(report: () => void) { this.report = report; observers.push(this) }
    observe() {}
  })
  const size = (width: number, height: number) => vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, width, height))
  const shown = () => { const { width, height } = tree as unknown as { width: number; height: number }; return { width, height } }

  size(0, 0)
  Object.assign(tree, { width: null, height: null })
  view = render(explorer('/wt/a'))
  expect(shown()).toEqual({ width: null, height: null })
  size(300.4, 500)
  act(() => observers.at(-1)!.report())
  expect(shown()).toEqual({ width: 300, height: 500 })
  size(250, 500)
  act(() => observers.at(-1)!.report())
  expect(shown()).toEqual({ width: 250, height: 500 })
  view.unmount()
  expect(observers.at(-1)!.disconnect).toHaveBeenCalled()
})
