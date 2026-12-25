// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Deferred<T> = { path: string; resolve: (value: T) => void; reject: (err: Error) => void }
const diffs: Deferred<string>[] = []
const baselines: Deferred<{ content: string; exists: boolean }>[] = []

function deferred<T>(list: Deferred<T>[], path: string): Promise<T> {
  return new Promise((resolve, reject) => { list.push({ path, resolve, reject }) })
}

vi.mock('../../hooks/useApi', () => ({
  fetchGitDiff: (_project: string, path: string) => deferred(diffs, path),
  fetchGitBaseline: (_project: string, path: string) => deferred(baselines, path),
}))

let signalGit = () => {}
vi.mock('../../hooks/useSSE', async () => {
  const { useState } = await import('react')
  return { useSignalCount: () => { const [count, setCount] = useState(0); signalGit = () => setCount(n => n + 1); return count } }
})

const { useWorkspaceDiff } = await import('../useWorkspaceDiff')

const RAW = (word: string) => `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-old\n+${word}\n`

type Props = { diffPath: string | null; filePath: string | null; content: string | null; git: number }
const mount = (props: Partial<Props>) => {
  const initialProps: Props = { diffPath: null, filePath: null, content: null, git: 0, ...props }
  return renderHook((p: Props) => useWorkspaceDiff({
    activeDiffPath: p.diffPath, activeFilePath: p.filePath, activeFileContent: p.content,
    projectName: 'p', worktree: null, gitData: p.git,
  }), { initialProps })
}
const settle = (run: () => void) => act(async () => { run() })
const props = (p: Partial<Props>): Props => ({ diffPath: null, filePath: null, content: null, git: 0, ...p })

beforeEach(() => { diffs.length = 0; baselines.length = 0 })
afterEach(cleanup)

describe('useWorkspaceDiff — the diff of the tab', () => {
  it('goes from loading to the parsed diff', async () => {
    const { result } = mount({ diffPath: 'a.ts' })
    expect(result.current.activeDiff).toMatchObject({ raw: null, parsed: null, loading: true })
    await settle(() => diffs[0].resolve(RAW('new')))
    expect(result.current.activeDiff).toMatchObject({ raw: RAW('new'), loading: false })
    expect(result.current.activeDiff?.parsed?.path).toBe('a.ts')
  })

  it('keeps the diff during a git refresh, and the same object when the answer is equal', async () => {
    const { result, rerender } = mount({ diffPath: 'a.ts' })
    await settle(() => diffs[0].resolve(RAW('new')))
    const shown = result.current.activeDiff
    rerender(props({ diffPath: 'a.ts', git: 1 }))
    expect(result.current.activeDiff).toBe(shown)
    await settle(() => diffs[1].resolve(RAW('new')))
    expect(result.current.activeDiff).toBe(shown)
  })

  it('loads again at a git signal, also when the git status stays equal', async () => {
    const { result } = mount({ diffPath: 'a.ts' })
    await settle(() => diffs[0].resolve(RAW('new')))
    await settle(() => signalGit())
    await settle(() => diffs[1].resolve(RAW('newer')))
    expect(result.current.activeDiff?.raw).toBe(RAW('newer'))
  })

  it('keeps the diff when a refresh fails', async () => {
    const { result, rerender } = mount({ diffPath: 'a.ts' })
    await settle(() => diffs[0].resolve(RAW('new')))
    rerender(props({ diffPath: 'a.ts', git: 1 }))
    await settle(() => diffs[1].reject(new Error('down')))
    expect(result.current.activeDiff).toMatchObject({ raw: RAW('new'), loading: false })
  })

  it('stops loading when the first read fails, and loads again with the next refresh', async () => {
    const { result, rerender } = mount({ diffPath: 'a.ts' })
    await settle(() => diffs[0].reject(new Error('down')))
    expect(result.current.activeDiff).toMatchObject({ raw: null, parsed: null, loading: false })
    rerender(props({ diffPath: 'a.ts', git: 1 }))
    expect(result.current.activeDiff).toMatchObject({ loading: true })
  })

  it('drops a late answer of the previous path, and starts again from loading on return', async () => {
    const { result, rerender } = mount({ diffPath: 'a.ts' })
    await settle(() => diffs[0].resolve(RAW('new')))
    rerender(props({ diffPath: 'b.ts' }))
    expect(result.current.activeDiff).toMatchObject({ parsed: null, loading: true })
    rerender(props({ diffPath: 'a.ts' }))
    await settle(() => diffs[1].resolve(RAW('late')))
    expect(result.current.activeDiff).toMatchObject({ parsed: null, loading: true })
    rerender(props({}))
    expect(result.current.activeDiff).toBeNull()
    rerender(props({ diffPath: 'a.ts' }))
    expect(result.current.activeDiff).toMatchObject({ parsed: null, loading: true })
  })
})

describe('useWorkspaceDiff — the gutter of the editor', () => {
  const baseline = { content: 'old\n', exists: true }

  it('compares the buffer with the baseline, also during and after a failed refresh', async () => {
    const { result, rerender } = mount({ filePath: 'a.ts', content: 'new\n' })
    expect(result.current.editorDiffHunks).toEqual([])
    await settle(() => baselines[0].resolve(baseline))
    expect(result.current.editorDiffHunks).toHaveLength(1)
    rerender(props({ filePath: 'a.ts', content: 'new\n', git: 1 }))
    expect(result.current.editorDiffHunks).toHaveLength(1)
    await settle(() => baselines[1].reject(new Error('down')))
    expect(result.current.editorDiffHunks).toHaveLength(1)
  })

  it('shows nothing for another file until its baseline is there, also on return', async () => {
    const { result, rerender } = mount({ filePath: 'a.ts', content: 'new\n' })
    await settle(() => baselines[0].resolve(baseline))
    rerender(props({ filePath: 'b.ts', content: 'new\n' }))
    expect(result.current.editorDiffHunks).toEqual([])
    rerender(props({ filePath: 'a.ts', content: 'new\n' }))
    expect(result.current.editorDiffHunks).toEqual([])
    await settle(() => baselines[2].resolve(baseline))
    expect(result.current.editorDiffHunks).toHaveLength(1)
  })

  it('reads HEAD again at a git signal: a commit can leave the status equal', async () => {
    const { result } = mount({ filePath: 'a.ts', content: 'new\n' })
    await settle(() => baselines[0].resolve(baseline))
    await settle(() => signalGit())
    await settle(() => baselines[1].resolve({ content: 'new\n', exists: true }))
    expect(result.current.editorDiffHunks).toEqual([])
  })
})
