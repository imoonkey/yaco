// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useOpenFile } from '../useOpenFile'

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

beforeEach(() => {
  vi.clearAllMocks()
  mocks.fileExists.mockResolvedValue(true)
  mocks.project = { name: 'p', path: '/r', worktree: null, effectivePath: '/r' }
})
const open = async (folder: string, file: { path: string; line?: number }) => {
  const { result } = renderHook(() => useOpenFile())
  await act(async () => result.current(folder, file))
}

it('opens a file, at its line if it has one, by its path in the checkout', async () => {
  await open('/r/sub', { path: '/r/sub/a.ts' })
  expect(mocks.openFile).toHaveBeenCalledWith('sub/a.ts')
  await open('/r', { path: '/r/b.ts', line: 7 })
  expect(mocks.openFileAtLine).toHaveBeenCalledWith('b.ts', 7)
})

it('opens nothing of a checkout that is not the open one', async () => {
  await open('/r/.wt/a', { path: '/r/.wt/a/a.ts' })
  expect(mocks.openFile).not.toHaveBeenCalled()
  expect(mocks.error).toHaveBeenCalledWith('The file is in another checkout: /r/.wt/a')
  mocks.project = { name: 'p', path: '/r', worktree: '/r/.wt/a', effectivePath: '/r/.wt/a' }
  await open('/r/.wt/a', { path: '/r/.wt/a/a.ts' })
  expect(mocks.openFile).toHaveBeenCalledWith('a.ts')
  expect(mocks.fileExists).toHaveBeenLastCalledWith('p', 'a.ts', '/r/.wt/a')
})

it('says that a file is missing', async () => {
  mocks.fileExists.mockResolvedValue(false)
  await open('/r', { path: '/r/gone.ts' })
  expect(mocks.openFile).not.toHaveBeenCalled()
  expect(mocks.error).toHaveBeenCalledWith('File not found: gone.ts')
})
