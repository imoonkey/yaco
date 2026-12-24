import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react'
import type { Project, AgentSession, FileNode, GitChange, SessionProvider, HistorySession, ProviderUsage, ProviderAccounts, AccountUseResult, ChatPrompt, PromptReply } from '../types'
import type { ComposerCatalog } from '../chat/picker'
import type { LiveTurn } from '../chat/live'
import type { ChatPage } from '../chat/transcript'
import type { SearchEntry } from '../lib/fuzzySearch'
import { useSSERefresh, type RefreshScope } from './useSSE'
import { ApiError } from '../lib/apiError'
import { coalesce, keepEqual } from '../lib/refresh'

export const API = '/api'
const FILE_TREE_FALLBACK_MS = 60_000

/** Append ?worktree=<abspath> (or &worktree=…) to a URL when a worktree is selected.
 *  The value is the worktree's absolute path (git-registered, realpath-validated
 *  server-side); url-encoded so the path separators survive the query string. */
export function appendWorktree(url: string, worktree?: string | null): string {
  if (!worktree) return url
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}worktree=${encodeURIComponent(worktree)}`
}

export async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API}${path}`, signal ? { signal } : undefined)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiError(res.status, body)
  }
  return res.json()
}

async function postJson<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const resBody = await res.json().catch(() => ({}))
    throw new ApiError(res.status, resBody)
  }
  return res.json()
}

/** Run async fn over items in batches to limit concurrency */
async function batchMap<T, R>(items: T[], fn: (item: T) => Promise<R>, limit = 6): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < items.length; i += limit) {
    const batch = await Promise.all(items.slice(i, i + limit).map(fn))
    results.push(...batch)
  }
  return results
}

export type AsyncData<T> = { data: T | null; error: Error | null; loading: boolean }

/** Generic polling hook with optional SSE-triggered refresh. One request at a time
 *  (`coalesce`); none in a hidden document, because the SSE stream opens again when the
 *  document is shown and refreshes all. `scope` limits the signals of `sseChannel`. An
 *  answer with the same content keeps `data`; `onAnswer` gets each answer, also an equal one. */
export function usePolling<T>(
  fetcher: (signal: AbortSignal) => Promise<T>, intervalMs: number, sseChannel?: string,
  { scope, onAnswer }: { scope?: RefreshScope; onAnswer?: (answer: T) => void } = {},
): AsyncData<T> & { refresh: () => Promise<void> } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)
  /** The fetcher that the mounted hook uses now; the answers of all others are dropped. */
  const activeRef = useRef<typeof fetcher | null>(null)
  // What is held belongs to the last fetcher, as the changes of another worktree.
  const [source, setSource] = useState(() => fetcher)
  if (source !== fetcher) {
    setSource(() => fetcher)
    setData(null)
    setError(null)
    setLoading(true)
  }
  const onAnswerRef = useRef(onAnswer)
  useEffect(() => { onAnswerRef.current = onAnswer })

  // `coalesce` calls nothing during render.
  // eslint-disable-next-line react-hooks/refs
  const refresh = useMemo(() => coalesce(async (signal) => {
    if (document.hidden || activeRef.current !== fetcher) return
    const outdated = () => signal.aborted || activeRef.current !== fetcher
    signal.addEventListener('abort', () => {
      if (activeRef.current !== fetcher) return
      setError(new Error('The server did not answer in time'))
      setLoading(false)
    })
    try {
      const answer = await fetcher(signal)
      if (outdated()) return
      setData(prev => keepEqual(prev, answer))
      setError(null)
      onAnswerRef.current?.(answer)
    } catch (e) {
      if (outdated()) return
      setError(e instanceof Error ? e : new Error(String(e)))
    }
    setLoading(false)
  }), [fetcher])

  useSSERefresh(sseChannel ?? '', () => { void refresh() }, scope)

  // Initial fetch + polling interval — restarts when fetcher changes (e.g. project switch)
  useEffect(() => {
    activeRef.current = fetcher
    void refresh()
    const id = setInterval(refresh, intervalMs)
    return () => { activeRef.current = null; clearInterval(id) }
  }, [fetcher, refresh, intervalMs])

  return { data, error, loading, refresh }
}

export function useProjects() {
  const fetcher = useCallback((signal: AbortSignal) => fetchJson<Project[]>('/projects', signal), [])
  return usePolling(fetcher, 60_000, 'projects')
}

interface UsageState {
  data: ProviderUsage[] | null
  error: Error | null
  loading: boolean
  refreshing: boolean
  refresh: () => Promise<void>
}

export function useUsage(): UsageState {
  const [data, setData] = useState<ProviderUsage[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const pollSeqRef = useRef(0)
  const refreshSeqRef = useRef(0)
  const refreshInFlightRef = useRef(false)

  const loadUsage = useCallback(async () => {
    if (document.hidden || refreshInFlightRef.current) return
    const seq = ++pollSeqRef.current
    const refreshSeq = refreshSeqRef.current
    try {
      const result = await fetchJson<ProviderUsage[]>('/usage')
      if (seq !== pollSeqRef.current) return
      if (refreshInFlightRef.current || refreshSeq !== refreshSeqRef.current) return
      setData(result)
      setError(null)
    } catch (e) {
      if (seq !== pollSeqRef.current || refreshSeq !== refreshSeqRef.current) return
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      if (seq === pollSeqRef.current) setLoading(false)
    }
  }, [])

  const refreshUsage = useCallback(async () => {
    const seq = ++refreshSeqRef.current
    refreshInFlightRef.current = true
    setRefreshing(true)
    try {
      const result = await postJson<ProviderUsage[]>('/usage/refresh')
      if (seq !== refreshSeqRef.current) return
      setData(result)
      setError(null)
    } catch (e) {
      if (seq !== refreshSeqRef.current) return
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      if (seq === refreshSeqRef.current) {
        refreshInFlightRef.current = false
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadUsage()
  }, [loadUsage])

  // Keep a compact 60s polling rhythm for header freshness, even while a manual
  // refresh may be in flight. Keep data from the previous tick so percentages
  // never disappear as a fresh request races.
  useEffect(() => {
    const load = () => { void loadUsage() }
    const id = setInterval(load, 60_000)
    document.addEventListener('visibilitychange', load)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', load) }
  }, [loadUsage])

  return { data, error, loading, refreshing, refresh: refreshUsage }
}

export interface AccountsState {
  accounts: ProviderAccounts[] | null
  error: Error | null
  /** Quota per `provider/name`: undefined while loading, null when there is none. A failed
   *  read has no windows and the reason in `error`. */
  quotas: Record<string, ProviderUsage | null>
  use: (provider: string, name: string) => Promise<AccountUseResult>
  save: (provider: string) => Promise<void>
}

/** Saved provider logins and the quota of each, fetched by account name (the
 *  CLI answers the live one from the live login), one request per profile.
 *  Loads on mount — the usage popover mounts it on open. A newer load or an
 *  unmount makes the answers of an older one ignored. */
export function useAccounts(): AccountsState {
  const [accounts, setAccounts] = useState<ProviderAccounts[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [quotas, setQuotas] = useState<Record<string, ProviderUsage | null>>({})
  const generationRef = useRef(0)

  const load = useCallback(async () => {
    const generation = ++generationRef.current
    const current = () => generation === generationRef.current
    let list: ProviderAccounts[]
    try {
      list = await fetchJson<ProviderAccounts[]>('/accounts')
    } catch (e) {
      if (current()) setError(e instanceof Error ? e : new Error(String(e)))
      return
    }
    if (!current()) return
    setAccounts(list)
    setError(null)
    setQuotas({})
    for (const entry of list) {
      for (const account of entry.accounts) {
        const key = `${entry.provider}/${account.name}`
        const query = `provider=${encodeURIComponent(entry.provider)}&account=${encodeURIComponent(account.name)}`
        fetchJson<ProviderUsage[]>(`/usage?${query}`)
          .then((result) => result[0] ?? null, (e: unknown): ProviderUsage => ({
            provider: entry.provider,
            windows: [],
            checkedAt: new Date().toISOString(),
            error: { code: 'UNAVAILABLE', message: e instanceof Error ? e.message : String(e) },
          }))
          .then((quota) => { if (current()) setQuotas((q) => ({ ...q, [key]: quota })) })
      }
    }
  }, [])

  useEffect(() => {
    void load()
    const generation = generationRef
    return () => { generation.current++ }
  }, [load])

  const use = useCallback(async (provider: string, name: string) => {
    try {
      return await postJson<AccountUseResult>('/accounts/use', { provider, name })
    } finally {
      // Also after a failure: a timed-out switch may still have completed.
      await load()
    }
  }, [load])

  const save = useCallback(async (provider: string) => {
    try {
      await postJson('/accounts/save', { provider })
    } finally {
      await load()
    }
  }, [load])

  return { accounts, error, quotas, use, save }
}

export type SessionCounts = Record<string, { active: number; total: number }>

/** The active and total sessions of each project. */
export function useSessionCounts() {
  const fetcher = useCallback((signal: AbortSignal) => fetchJson<SessionCounts>('/sessions/counts', signal), [])
  return usePolling(fetcher, 30_000, 'sessions')
}

export function useSessions(projectName?: string | null, onAnswer?: (sessions: AgentSession[]) => void) {
  const fetcher = useCallback(
    (signal: AbortSignal) => fetchJson<AgentSession[]>(projectName ? `/sessions?project=${encodeURIComponent(projectName)}` : '/sessions', signal),
    [projectName]
  )
  return usePolling(fetcher, 30_000, 'sessions', { onAnswer })
}

export function useFileTree(projectName: string | null, worktree?: string | null) {
  const [data, setData] = useState<FileNode[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const loadedDirsRef = useRef(new Set<string>())
  /** Each optimistic change of the tree. A refresh that started before one is outdated. */
  const patchesRef = useRef(0)
  /** The `loadRoot` of the project and worktree on screen; null after an unmount. */
  const activeRootRef = useRef<unknown>(null)
  // Current worktree mirrored for async child-load guards: a fetch issued for
  // worktree A that resolves after a switch to B is dropped (captured != current)
  // — never merged into B's tree (design §P3 race guards, r2 §C). useLayoutEffect
  // (not passive) so the ref is current BEFORE any async fetch callback can run:
  // commit→layout-effect is one synchronous task, so no fetch resolves in between.
  // A passive effect would leave a post-commit/pre-flush window where a resolving
  // A-fetch reads a stale ref and leaks into B.
  const worktreeRef = useRef(worktree)
  useLayoutEffect(() => { worktreeRef.current = worktree })
  // Per-worktree-epoch abort: a worktree switch aborts every in-flight root + child
  // load for the previous worktree. expandDir reads the live epoch signal at call
  // time, so its child fetch is cancelled by the same switch that supersedes it.
  const wtAbortRef = useRef<AbortController | null>(null)

  // Fetch root-level entries
  const loadRoot = useCallback(async (signal?: AbortSignal) => {
    if (!projectName) { setData([]); return }
    const captured = worktree
    try {
      const root = await fetchJson<FileNode[]>(appendWorktree(`/files/${encodeURIComponent(projectName)}`, worktree), signal)
      // Drop a root load that resolved after a worktree switch — the captured check
      // closes the window the abort can't (a fetch that resolved just before its
      // epoch was aborted). Mirrors expandDir / refreshExpanded.
      if (worktreeRef.current !== captured) return
      setData(root)
      setError(null)
      loadedDirsRef.current.clear()
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      // A stale-worktree failure must not surface its error on the current view.
      if (worktreeRef.current !== captured) return
      setError(e instanceof Error ? e : new Error(String(e)))
    }
  }, [projectName, worktree])

  // Initial load + project/worktree change. With the workspace no longer remounting
  // per worktree (P3 drop-remount), the previous worktree's tree + loaded-dir tracking
  // must be dropped BEFORE the next paint on a switch: otherwise the explorer commits a
  // frame of the old worktree's rows while the new root loads, and a destructive op
  // (delete / move / rename) armed on one of those rows would execute against the NEWLY
  // selected worktree. useLayoutEffect clears synchronously pre-paint so no stale frame
  // is ever shown or interactable. The cleanup aborts the previous worktree's in-flight
  // loads (root + expandDir children sharing the epoch signal) so none resolve into the
  // new tree. loadRoot() sets state only after its await — no synchronous cascade.
  useLayoutEffect(() => {
    const ac = new AbortController()
    wtAbortRef.current = ac
    activeRootRef.current = loadRoot
    /* eslint-disable react-hooks/set-state-in-effect */
    setData(null)
    setError(null)
    /* eslint-enable react-hooks/set-state-in-effect */
    loadedDirsRef.current.clear()
    void loadRoot(ac.signal)
    return () => { ac.abort(); activeRootRef.current = null }
  }, [loadRoot])

  // Helper: merge children into tree at a given dir path
  const mergeChildren = useCallback((dirPath: string, children: FileNode[]) => {
    setData(prev => {
      if (!prev) return prev
      return updateNodeChildren(prev, dirPath, children)
    })
  }, [])

  // Expand a directory: fetch its children and merge into tree
  const expandDir = useCallback(async (dirPath: string) => {
    if (!projectName || loadedDirsRef.current.has(dirPath)) return
    loadedDirsRef.current.add(dirPath)
    const captured = worktree
    try {
      const children = await fetchJson<FileNode[]>(
        appendWorktree(`/files/${encodeURIComponent(projectName)}/children?dir=${encodeURIComponent(dirPath)}`, worktree),
        wtAbortRef.current?.signal,
      )
      // Drop a child load that resolved after a worktree switch — never merge
      // worktree A's children into worktree B's tree. Leave loadedDirs untouched:
      // loadRoot already cleared it for the new worktree, and a re-expand there must
      // be free to re-fetch.
      if (worktreeRef.current !== captured) return
      mergeChildren(dirPath, children)
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      // A stale-worktree failure must not delete the CURRENT worktree's loadedDirs
      // tracking (it was cleared/repopulated for the new worktree by loadRoot).
      if (worktreeRef.current !== captured) return
      console.warn(`useFileTree: failed to expand dir "${dirPath}"`, e)
      loadedDirsRef.current.delete(dirPath)
    }
  }, [projectName, worktree, mergeChildren])

  // SSE refresh: reload root + all expanded dirs, one cycle at a time. A cycle is outdated,
  // and changes nothing, after a project or worktree switch, an unmount, or an optimistic
  // change of the tree: it can hold the rows from before that change.
  const reload = useCallback(async (signal: AbortSignal) => {
    if (!projectName || document.hidden || activeRootRef.current !== loadRoot) return
    const patches = patchesRef.current
    const outdated = () => signal.aborted || activeRootRef.current !== loadRoot || patches !== patchesRef.current

    try {
      const root = await fetchJson<FileNode[]>(appendWorktree(`/files/${encodeURIComponent(projectName)}`, worktree), signal)
      // Re-fetch expanded dirs in batches of 6
      const known = new Set(loadedDirsRef.current)
      const results = await batchMap([...known], async (dirPath) => {
        if (outdated()) return null
        try {
          return { dirPath, children: await fetchJson<FileNode[]>(
            appendWorktree(`/files/${encodeURIComponent(projectName)}/children?dir=${encodeURIComponent(dirPath)}`, worktree),
            signal,
          ) }
        } catch {
          if (!outdated()) loadedDirsRef.current.delete(dirPath)
          return null
        }
      })
      if (outdated()) return
      // Build the tree: start from root, merge in all expanded dirs
      let tree = root
      for (const r of results) {
        if (r) tree = updateNodeChildren(tree, r.dirPath, r.children)
      }
      // A folder that was opened during the cycle keeps the rows that it has now.
      const opened = [...loadedDirsRef.current].filter(dirPath => !known.has(dirPath))
      setData(prev => keepEqual(prev, opened.reduce(
        (next, dirPath) => updateNodeChildren(next, dirPath, childrenOf(prev ?? [], dirPath)), tree)))
      setError(null)
    } catch (e) {
      if (!outdated()) setError(e instanceof Error ? e : new Error(String(e)))
    }
  }, [projectName, worktree, loadRoot])
  // `coalesce` calls nothing during render.
  // eslint-disable-next-line react-hooks/refs
  const refreshExpanded = useMemo(() => coalesce(reload), [reload])

  useSSERefresh('filetree', refreshExpanded, { project: projectName, worktree: worktree ?? null })

  // Foreground refresh
  useEffect(() => {
    const onForeground = () => { if (!document.hidden) void refreshExpanded() }
    window.addEventListener('focus', onForeground)
    document.addEventListener('visibilitychange', onForeground)
    const id = window.setInterval(() => { void refreshExpanded() }, FILE_TREE_FALLBACK_MS)
    return () => {
      window.removeEventListener('focus', onForeground)
      document.removeEventListener('visibilitychange', onForeground)
      window.clearInterval(id)
    }
  }, [refreshExpanded])

  const clearLoadedDirs = useCallback(() => { loadedDirsRef.current.clear() }, [])

  const patchTree: typeof setData = useCallback((change) => {
    patchesRef.current++
    setData(change)
  }, [])

  return { data, error, refresh: refreshExpanded, expandDir, patchTree, clearLoadedDirs }
}

function childrenOf(nodes: FileNode[], dirPath: string): FileNode[] {
  const parent = nodes.find(node => node.path === dirPath || dirPath.startsWith(`${node.path}/`))
  if (!parent) return []
  return parent.path === dirPath ? parent.children ?? [] : childrenOf(parent.children ?? [], dirPath)
}

/** Recursively replace children of a dir node at the given path */
function updateNodeChildren(nodes: FileNode[], dirPath: string, children: FileNode[]): FileNode[] {
  return nodes.map(node => {
    if (node.path === dirPath && node.type === 'dir') {
      return { ...node, children }
    }
    if (node.children && node.children.length > 0) {
      return { ...node, children: updateNodeChildren(node.children, dirPath, children) }
    }
    return node
  })
}

export function useFileContent(projectName: string | null, filePath: string | null) {
  const [content, setContent] = useState<string | null>(null)
  const [revision, setRevision] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)

  // Data-fetching effect: the synchronous setState calls reset on cleared inputs and
  // drive the loading flag; the fetched content arrives via the async .then.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!projectName || !filePath) { setContent(null); setRevision(null); return }
    let cancelled = false
    setLoading(true)
    fetchJson<{ content: string; revision: number }>(`/files/${encodeURIComponent(projectName)}/content?path=${encodeURIComponent(filePath)}`)
      .then(r => { if (!cancelled) { setContent(r.content); setRevision(r.revision) } })
      .catch(() => { if (!cancelled) { setContent(null); setRevision(null) } })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [projectName, filePath])
  /* eslint-enable react-hooks/set-state-in-effect */

  return { content, revision, loading }
}

export async function addProject(name: string, path: string): Promise<void> {
  await postJson('/projects', { name, path })
}

export async function removeProject(name: string): Promise<void> {
  const res = await fetch(`${API}/projects/${encodeURIComponent(name)}`, { method: 'DELETE' })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
}

export async function reorderProjects(order: string[]): Promise<Project[]> {
  return postJson<Project[]>('/projects/reorder', { order })
}

export async function startSession(provider: SessionProvider, projectPath: string, resumeId?: string, name?: string): Promise<string> {
  const result = await postJson<{ name: string }>('/sessions/start', {
    provider,
    name,
    cwd: projectPath,
    ...(resumeId ? { resumeId } : {}),
  })
  return result.name
}

/** Start a session of `provider` that goes on with the work of `name`. */
export async function continueSession(name: string, provider: SessionProvider): Promise<string> {
  return (await postJson<{ name: string }>(`/sessions/${encodeURIComponent(name)}/continue`, { provider })).name
}

/** One page of a session's chat, and what its agent does now. The cursor is a byte offset in its log; none asks
 *  for the newest page. */
export function fetchChatPage(
  name: string, cursor: { before: number; large?: 1 } | { after: number } | null, signal: AbortSignal,
): Promise<ChatPage & { live: LiveTurn | null }> {
  const query = cursor ? `?${new URLSearchParams(Object.entries(cursor).map(([k, v]) => [k, String(v)]))}` : ''
  return fetchJson<ChatPage & { live: LiveTurn | null }>(`/sessions/${encodeURIComponent(name)}/chat${query}`, signal)
}

/** `images` are names that `uploadImage` gave. */
export async function sendToSession(name: string, text: string, images: string[]): Promise<void> {
  await postJson(`/sessions/${encodeURIComponent(name)}/send`, { text, images })
}

/** Store an image for a message. The answer is its name on the server. */
export async function uploadImage(image: Blob): Promise<string> {
  const res = await fetch(`${API}/uploads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: image,
  })
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})))
  return (await res.json() as { name: string }).name
}

export const uploadUrl = (name: string): string => `${API}/uploads/${encodeURIComponent(name)}`

/** `inputHeld`: the input box of the terminal holds text after the stop. */
export function interruptSession(name: string): Promise<{ inputHeld: boolean }> {
  return postJson(`/sessions/${encodeURIComponent(name)}/interrupt`)
}

/** The skills and commands that a message to this agent can name. */
export function fetchComposerCatalog(name: string, signal: AbortSignal): Promise<ComposerCatalog> {
  return fetchJson<ComposerCatalog>(`/sessions/${encodeURIComponent(name)}/composer`, signal)
}

/** The files and folders below the working directory of this agent. */
export function fetchSessionFiles(name: string, signal: AbortSignal): Promise<SearchEntry[]> {
  return fetchJson<SearchEntry[]>(`/sessions/${encodeURIComponent(name)}/files`, signal)
}

/** The reply that the agent's TUI suggests now, or null. */
export async function fetchSuggestion(name: string, signal: AbortSignal): Promise<string | null> {
  return (await fetchJson<{ text: string | null }>(`/sessions/${encodeURIComponent(name)}/suggestion`, signal)).text
}

/** What a `blocked` agent asks. Null: it is not blocked any more. */
export async function fetchPrompt(name: string, signal: AbortSignal): Promise<ChatPrompt | null> {
  return (await fetchJson<{ prompt: ChatPrompt | null }>(`/sessions/${encodeURIComponent(name)}/prompt`, signal)).prompt
}

/** Answer that prompt. To send the same answer again is safe: it goes out once. */
export async function answerPrompt(name: string, id: string, reply: PromptReply): Promise<void> {
  await postJson(`/sessions/${encodeURIComponent(name)}/answer`, { id, ...reply })
}

export async function closeSession(name: string): Promise<void> {
  await postJson(`/sessions/${encodeURIComponent(name)}/close`)
}

export async function renameSession(name: string, newName: string): Promise<void> {
  await postJson(`/sessions/${encodeURIComponent(name)}/rename`, { name: newName })
}

export async function fetchSessionText(name: string, signal?: AbortSignal): Promise<string> {
  const r = await fetchJson<{ text: string }>(`/sessions/${encodeURIComponent(name)}/text`, signal)
  return r.text
}

/** False for a folder too: it has no content to show. */
export async function fileExists(projectName: string, filePath: string, worktree?: string | null): Promise<boolean> {
  const res = await fetch(`${API}${appendWorktree(`/files/${encodeURIComponent(projectName)}/content?path=${encodeURIComponent(filePath)}`, worktree)}`)
  await res.body?.cancel()
  return res.status !== 404 && res.status !== 400
}

export async function saveFileContent(projectName: string, filePath: string, content: string, baseRevision?: number, worktree?: string | null): Promise<{ revision: number }> {
  const res = await fetch(`${API}${appendWorktree(`/files/${encodeURIComponent(projectName)}/content?path=${encodeURIComponent(filePath)}`, worktree)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, baseRevision }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiError(res.status, body)
  }
  return res.json()
}

export async function createFile(projectName: string, path: string, worktree?: string | null): Promise<void> {
  await postJson(appendWorktree(`/files/${encodeURIComponent(projectName)}/create-file`, worktree), { path })
}

export async function createDir(projectName: string, path: string, worktree?: string | null): Promise<void> {
  await postJson(appendWorktree(`/files/${encodeURIComponent(projectName)}/create-dir`, worktree), { path })
}

export async function moveFile(projectName: string, sourcePath: string, destDir: string, worktree?: string | null): Promise<string> {
  const r = await postJson<{ newPath: string }>(appendWorktree(`/files/${encodeURIComponent(projectName)}/move`, worktree), { sourcePath, destDir })
  return r.newPath
}

export async function renameFile(projectName: string, oldPath: string, newPath: string, worktree?: string | null): Promise<void> {
  await postJson(appendWorktree(`/files/${encodeURIComponent(projectName)}/rename`, worktree), { oldPath, newPath })
}

export async function deleteFile(projectName: string, path: string, worktree?: string | null): Promise<void> {
  await postJson(appendWorktree(`/files/${encodeURIComponent(projectName)}/delete`, worktree), { path })
}

export async function revealInFinder(projectName: string, path: string, worktree?: string | null): Promise<void> {
  await postJson(appendWorktree(`/files/${encodeURIComponent(projectName)}/reveal`, worktree), { path })
}

// --- Browse ---

export interface BrowseEntry {
  name: string
  path: string
  isGit: boolean
}

export async function browseDirs(prefix: string): Promise<BrowseEntry[]> {
  const res = await fetchJson<{ entries: BrowseEntry[] }>(`/browse?prefix=${encodeURIComponent(prefix)}`)
  return res.entries
}

// --- Git ---

export interface GitStatusResponse {
  changes: GitChange[]
  stale: boolean
  /** The project folder is in no git repository. */
  noRepo?: boolean
  stats?: { added: number; deleted: number }
}

export function useGitStatus(projectName: string | null, worktree?: string | null) {
  const fetcher = useCallback(
    (signal: AbortSignal) => projectName ? fetchJson<GitStatusResponse>(appendWorktree(`/git/${encodeURIComponent(projectName)}/status`, worktree), signal) : Promise.resolve({ changes: [], stale: false }),
    [projectName, worktree]
  )
  return usePolling(fetcher, 30_000, 'git', { scope: { project: projectName, worktree: worktree ?? null } })
}

export function useHistory(projectName: string | null): AsyncData<HistorySession[]> & { refresh: () => Promise<void> } {
  const [data, setData] = useState<HistorySession[] | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    if (!projectName) { setData(null); return }
    setLoading(true)
    try {
      const result = await fetchJson<HistorySession[]>(`/sessions/history?project=${encodeURIComponent(projectName)}`)
      setData(result)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
    }
  }, [projectName])

  return { data, error, loading, refresh }
}

export async function fetchGitDiff(projectName: string, filePath: string, base?: string, compare?: string, worktree?: string | null): Promise<string> {
  let url = `/git/${encodeURIComponent(projectName)}/diff?path=${encodeURIComponent(filePath)}`
  if (base) url += `&base=${encodeURIComponent(base)}`
  if (compare) url += `&compare=${encodeURIComponent(compare)}`
  const r = await fetchJson<{ diff: string }>(appendWorktree(url, worktree))
  return r.diff
}

export async function fetchGitBaseline(projectName: string, filePath: string, worktree?: string | null): Promise<{ content: string; exists: boolean }> {
  return fetchJson(appendWorktree(`/git/${encodeURIComponent(projectName)}/baseline?path=${encodeURIComponent(filePath)}`, worktree))
}

export interface GitRefsResult {
  branches: string[]
  tags: string[]
  recentCommits: { hash: string; subject: string; date: string; author: string }[]
}

export async function fetchGitRefs(projectName: string, worktree?: string | null): Promise<GitRefsResult> {
  return fetchJson<GitRefsResult>(appendWorktree(`/git/${encodeURIComponent(projectName)}/refs`, worktree))
}

export async function fetchGitCompare(projectName: string, base: string, compare: string, worktree?: string | null): Promise<{ files: GitChange[]; stats: { added: number; deleted: number } }> {
  return fetchJson(appendWorktree(`/git/${encodeURIComponent(projectName)}/compare?base=${encodeURIComponent(base)}&compare=${encodeURIComponent(compare)}`, worktree))
}
