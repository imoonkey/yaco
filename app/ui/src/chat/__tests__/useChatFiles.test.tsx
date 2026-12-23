// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { FileRef } from '../filePaths'
import { useChatFiles } from '../useChatFiles'

const mocks = vi.hoisted(() => ({
  fileExists: vi.fn(), error: vi.fn(), openFile: vi.fn(), openFileAtLine: vi.fn(),
  project: { name: 'p', path: '/r', worktree: null as string | null, effectivePath: '/r' },
}))
vi.mock('../../hooks/useApi', () => ({ fileExists: mocks.fileExists }))
vi.mock('sonner', () => ({ toast: { error: mocks.error } }))
vi.mock('../../workspace/context', () => ({
  useWorkspaceEnv: () => ({ project: mocks.project, worktrees: [{ id: '/r' }, { id: '/r/.wt/a' }] }),
  useWorkspaceCommands: () => ({ openFile: mocks.openFile, openFileAtLine: mocks.openFileAtLine }),
}))

const PRIMARY = { name: 'p', path: '/r', worktree: null, effectivePath: '/r' }
const WORKTREE = { name: 'p', path: '/r', worktree: '/r/.wt/a', effectivePath: '/r/.wt/a' }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.fileExists.mockResolvedValue(true)
  mocks.project = PRIMARY
})
const mount = (folder: string) => renderHook(() => useChatFiles(folder))
const open = async (folder: string, file: FileRef) => {
  const { result } = mount(folder)
  await act(async () => result.current.open(file))
}

it('has the folder of the session only while its checkout is open', () => {
  expect(mount('/r/sub').result.current.folder).toBe('/r/sub')
  const { result, rerender } = mount('/r/.wt/a')
  expect(result.current.folder).toBeUndefined()
  mocks.project = WORKTREE
  rerender()
  expect(result.current.folder).toBe('/r/.wt/a')
  expect(mount('/r/sub').result.current.folder).toBeUndefined()
})

it('opens a file by its path in the checkout, at its line if it has one', async () => {
  await open('/r/sub', { path: '/r/sub/a.ts' })
  expect(mocks.openFile).toHaveBeenCalledWith('sub/a.ts')
  await open('/r', { path: '/r/b.ts', line: 7 })
  expect(mocks.openFileAtLine).toHaveBeenCalledWith('b.ts', 7)
  mocks.project = WORKTREE
  await open('/r/.wt/a', { path: '/r/.wt/a/a.ts' })
  expect(mocks.openFile).toHaveBeenLastCalledWith('a.ts')
  expect(mocks.fileExists).toHaveBeenLastCalledWith('p', 'a.ts', '/r/.wt/a')
})

it('says that a file is missing', async () => {
  mocks.fileExists.mockResolvedValue(false)
  await open('/r', { path: '/r/gone.ts' })
  expect(mocks.openFile).not.toHaveBeenCalled()
  expect(mocks.error).toHaveBeenCalledWith('File not found: gone.ts')
})

it('opens nothing when the checkout changes before the answer', async () => {
  let answer = (_: boolean) => {}
  mocks.fileExists.mockReturnValue(new Promise<boolean>((resolve) => { answer = resolve }))
  const { result, rerender } = mount('/r')
  act(() => result.current.open({ path: '/r/a.ts' }))
  mocks.project = WORKTREE
  rerender()
  await act(async () => answer(true))
  expect(mocks.openFile).not.toHaveBeenCalled()
})
