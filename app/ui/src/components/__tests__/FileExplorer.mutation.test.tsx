// @vitest-environment jsdom
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { moveFile, renameFile } from '../../hooks/useApi'
import type { FileNode } from '../../types'

type TreeCallbacks = {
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
}))

const { FileExplorer } = await import('../FileExplorer')

const nodes: FileNode[] = [
  { name: 'dir', path: 'dir', type: 'dir', children: [] },
  { name: 'a.txt', path: 'a.txt', type: 'file' },
  { name: 'b.txt', path: 'b.txt', type: 'file' },
]
const onFileRenamed = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 400))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  render(<FileExplorer projectName="p" projectPath="/p" tree={nodes} gitMap={new Map()} gitFolders={new Set()}
    selectedFile={null} onSelectFile={() => {}} onFocusExplorer={() => {}} onFileRenamed={onFileRenamed} />)
})

describe('open tabs after a rename or a move', () => {
  const rename = () => act(() => tree.onRename({ id: 'a.txt', name: 'b.txt' }))
  const move = () => act(() => tree.onMove({ dragIds: ['a.txt'], parentId: 'dir', index: 0 }))

  it('keeps them and gives the reason when the server refuses', async () => {
    vi.mocked(renameFile).mockRejectedValue(new Error('target already exists'))
    vi.mocked(moveFile).mockRejectedValue(new Error('target already exists'))
    await rename()
    expect(toastError).toHaveBeenLastCalledWith('Failed to rename: target already exists')
    await move()
    expect(toastError).toHaveBeenLastCalledWith('Failed to move: target already exists')
    expect(onFileRenamed).not.toHaveBeenCalled()
  })

  it('retargets them when it worked', async () => {
    await rename()
    expect(onFileRenamed).toHaveBeenLastCalledWith('a.txt', 'b.txt')
    await move()
    expect(onFileRenamed).toHaveBeenLastCalledWith('a.txt', 'dir/a.txt')
  })
})
