// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileRef } from '../filePaths'
import { useChatFiles } from '../useChatFiles'

const mocks = vi.hoisted(() => ({
  fileExists: vi.fn(), fetchSessionFiles: vi.fn(), toast: vi.fn(), error: vi.fn(), followLink: vi.fn(),
  project: { name: 'p', path: '/r', worktree: null as string | null, effectivePath: '/r' },
}))
vi.mock('../../hooks/useApi', () => ({ fileExists: mocks.fileExists, fetchSessionFiles: mocks.fetchSessionFiles }))
vi.mock('sonner', () => ({ toast: Object.assign((text: string) => mocks.toast(text), { error: mocks.error }) }))
vi.mock('../../workspace/context', () => ({
  useWorkspaceEnv: () => ({ project: mocks.project, worktrees: [{ id: '/r' }, { id: '/r/.wt/a' }] }),
  useWorkspaceCommands: () => ({ followLink: mocks.followLink }),
}))

const PRIMARY = { name: 'p', path: '/r', worktree: null, effectivePath: '/r' }
const WORKTREE = { name: 'p', path: '/r', worktree: '/r/.wt/a', effectivePath: '/r/.wt/a' }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.fileExists.mockResolvedValue(true)
  mocks.fetchSessionFiles.mockResolvedValue([])
  mocks.project = PRIMARY
})
const mount = (folder: string) => renderHook(() => useChatFiles('s', folder))
const open = async (folder: string, file: FileRef) => {
  const { result } = mount(folder)
  await act(async () => result.current.open(file))
}

it('has the place of the session only while its checkout is open', () => {
  expect(mount('/r/sub').result.current.place).toEqual({ root: '/r', folder: '/r/sub' })
  const { result, rerender } = mount('/r/.wt/a')
  expect(result.current.place).toBeUndefined()
  mocks.project = WORKTREE
  rerender()
  expect(result.current.place).toEqual({ root: '/r/.wt/a', folder: '/r/.wt/a' })
  expect(mount('/r/sub').result.current.place).toBeUndefined()
})

it('opens a file by its path in the checkout, at its line if it has one', async () => {
  await open('/r/sub', { name: 'a.ts', folder: '/r/sub' })
  expect(mocks.followLink).toHaveBeenCalledWith({ path: 'sub/a.ts', keepFocus: false })
  await open('/r', { name: 'b.ts', folder: '/r', line: 7 })
  expect(mocks.followLink).toHaveBeenCalledWith({ path: 'b.ts', line: 7, keepFocus: false })
  mocks.project = WORKTREE
  await open('/r/.wt/a', { name: 'a.ts', folder: '/r/.wt/a' })
  expect(mocks.followLink).toHaveBeenLastCalledWith({ path: 'a.ts', keepFocus: false })
  expect(mocks.fileExists).toHaveBeenLastCalledWith('p', 'a.ts', '/r/.wt/a')
})

it('leaves the focus where the user went before the answer', async () => {
  let answer = (_: boolean) => {}
  mocks.fileExists.mockReturnValue(new Promise<boolean>(resolve => { answer = resolve }))
  await open('/r', { name: 'b.ts', folder: '/r', line: 7 })
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
  await act(async () => answer(true))
  expect(mocks.followLink).toHaveBeenLastCalledWith({ path: 'b.ts', line: 7, keepFocus: true })
})

it('says that a file is missing', async () => {
  mocks.fileExists.mockResolvedValue(false)
  await open('/r', { name: 'docs/gone.ts', folder: '/r' })
  expect(mocks.followLink).not.toHaveBeenCalled()
  expect(mocks.error).toHaveBeenCalledWith('File not found: docs/gone.ts')
})

it('opens nothing when the checkout changes before the answer', async () => {
  let answer = (_: boolean) => {}
  mocks.fileExists.mockReturnValue(new Promise<boolean>((resolve) => { answer = resolve }))
  const { result, rerender } = mount('/r')
  act(() => result.current.open({ name: 'a.ts', folder: '/r' }))
  mocks.project = WORKTREE
  rerender()
  await act(async () => answer(true))
  expect(mocks.followLink).not.toHaveBeenCalled()
})

it('opens nothing after the end of its view', async () => {
  let answer = (_: boolean) => {}
  mocks.fileExists.mockReturnValue(new Promise<boolean>((resolve) => { answer = resolve }))
  const { result, unmount } = mount('/r')
  act(() => result.current.open({ name: 'a.ts', folder: '/r' }))
  unmount()
  await act(async () => answer(true))
  expect(mocks.followLink).not.toHaveBeenCalled()
})

describe('a name that is relative to where the agent worked', () => {
  const disk = (...paths: string[]) => mocks.fileExists.mockImplementation(async (_p: string, path: string) => paths.includes(path))
  const index = (...paths: string[]) => mocks.fetchSessionFiles.mockResolvedValue(paths.map(path => ({ path, name: path, type: 'file' })))

  it('opens from that folder, not the file of the same name in the root', async () => {
    disk('docs/x/todo.md', 'todo.md')
    await open('/r', { name: 'todo.md', folder: '/r/docs/x', line: 4 })
    expect(mocks.followLink).toHaveBeenCalledWith({ path: 'docs/x/todo.md', line: 4, keepFocus: false })
  })
  it('opens from the nearest parent that has it', async () => {
    disk('docs/todo.md', 'todo.md')
    await open('/r', { name: 'todo.md', folder: '/r/docs/x' })
    expect(mocks.followLink).toHaveBeenCalledWith({ path: 'docs/todo.md', keepFocus: false })
    expect(mocks.fetchSessionFiles).not.toHaveBeenCalled()
  })
  it('opens the one file of the search index that exists, with no message', async () => {
    disk('sub/z/todo.md')
    index('docs/deleted/todo.md', 'sub/z/todo.md', 'sub/other.md')
    await open('/r', { name: 'todo.md', folder: '/r/docs' })
    expect(mocks.followLink).toHaveBeenCalledWith({ path: 'sub/z/todo.md', keepFocus: false })
    expect(mocks.toast).not.toHaveBeenCalled()
  })
  it('opens the closest of several and names it', async () => {
    disk('b/todo.md', 'docs/z/todo.md')
    index('b/todo.md', 'docs/z/todo.md')
    await open('/r', { name: 'todo.md', folder: '/r/docs' })
    expect(mocks.followLink).toHaveBeenCalledWith({ path: 'docs/z/todo.md', keepFocus: false })
    expect(mocks.toast).toHaveBeenCalledWith('Opened docs/z/todo.md. The agent can mean another todo.md.')
  })
  it('names the file when nobody knows where the agent worked', async () => {
    await open('/r', { name: 'todo.md' })
    expect(mocks.followLink).toHaveBeenCalledWith({ path: 'todo.md', keepFocus: false })
    expect(mocks.toast).toHaveBeenCalledWith('Opened todo.md. The agent can mean another todo.md.')
    await open('/r', { name: '/r/todo.md' })
    expect(mocks.toast).toHaveBeenCalledTimes(1)
    disk('docs/todo.md')
    index('docs/todo.md')
    await open('/r', { name: 'todo.md' })
    expect(mocks.toast).toHaveBeenLastCalledWith('Opened docs/todo.md. The agent can mean another todo.md.')
  })
  it('does not search for an absolute name', async () => {
    disk()
    index('b/todo.md')
    await open('/r', { name: '/r/todo.md', folder: '/r' })
    expect(mocks.fetchSessionFiles).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledWith('File not found: /r/todo.md')
  })
  it('takes the index from the folder of the session', async () => {
    disk('sub/z/todo.md')
    index('z/todo.md')
    await open('/r/sub', { name: 'todo.md', folder: '/r/docs' })
    expect(mocks.followLink).toHaveBeenCalledWith({ path: 'sub/z/todo.md', keepFocus: false })
  })
})
