import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react'
import type { Project, AgentSession, FileNode, GitChange, SessionProvider, HistorySession, ProviderUsage, ProviderAccounts, AccountUseResult, ChatPrompt, ModelChoices, OpenMenu, PromptPermission, PromptReply } from '../types'
import type { ComposerCatalog } from '../chat/picker'
import type { LiveTurn } from '../chat/live'
import type { ChatPage, SessionContext } from '../chat/transcript'
import type { SearchEntry } from '../lib/fuzzySearch'
import { readFailed, useSSERefresh, type RefreshScope } from './useSSE'
import { assertOk, errorText } from '../lib/apiError'
import { lastAnswers, type LastAnswers } from '../lib/lastAnswers'
import { coalesce, keepEqual } from '../lib/refresh'
import { liveFetch } from '../lib/liveFetch'
import { openFolders, withParents } from '../lib/openFolders'
import { SESSION_LIMIT_MS, sureWrite, write } from '../lib/write'

declare global {
  /** Requests that index.html sent, by path. */
  interface Window { __ahead?: Record<string, Promise<Response>> }
}

export const API = '/api'
const FILE_TREE_FALLBACK_MS = 60_000
/** These are longer than what the server allows itself (`lib/constants.ts` there). */
const USAGE_LIMIT_MS = 150_000
const SEND_IMAGE_LIMIT_MS = 21_000
/** An image of 10 MB from a phone. */
const UPLOAD_LIMIT_MS = 300_000
const WORKTREE_LIMIT_MS = 300_000
const ACCOUNTS_READ_LIMIT_MS = 30_000
/** The next look of a chat waits for this one, and a dead connection gives no error. */
const CHAT_READ_LIMIT_MS = 20_000

export function appendWorktree(url: string, worktree?: string | null): string {
  if (!worktree) return url
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}worktree=${encodeURIComponent(worktree)}`
}

export async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const ahead = window.__ahead?.[path]
  if (ahead) delete window.__ahead![path]
  try {
    const res = await (ahead ?? liveFetch(`${API}${path}`, signal))
    await assertOk(res)
    return await res.json()
  } catch (e) {
    if (!signal?.aborted) readFailed()
    throw e
  }
}

async function fetchChatJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal.aborted) abort()
  signal.addEventListener('abort', abort)
  const timer = setTimeout(abort, CHAT_READ_LIMIT_MS)
  try {
    return await fetchJson<T>(path, controller.signal)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

const postJson = async <T>(path: string, body?: unknown, limitMs?: number): Promise<T> =>
  (await write<T>('POST', `${API}${path}`, body, limitMs)).data

async function batchMap<T, R>(items: T[], fn: (item: T) => Promise<R>, limit = 6): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < items.length; i += limit) {
    const batch = await Promise.all(items.slice(i, i + limit).map(fn))
    results.push(...batch)
  }
  return results
}

export type AsyncData<T> = { data: T | null; error: Error | null; loading: boolean }

/** Enough for the projects and worktrees that a user goes between. */
const KEPT_LISTS = 40

/** No request in a hidden document: `useSSE` refreshes all when it is shown. */
export function usePolling<T>(
  fetcher: (signal: AbortSignal) => Promise<T>, intervalMs: number, sseChannel?: string,
  { scope, onAnswer, last }: {
    scope?: RefreshScope
    onAnswer?: (answer: T) => void
    /** `data` starts with the last answer for this key. */
    last?: { answers: LastAnswers<T>; key: string }
  } = {},
): AsyncData<T> & {
  /** `data` is an answer to this fetcher and not a kept one. */
  current: boolean
  refresh: () => Promise<void>
} {
  const kept = () => (last ? last.answers.get(last.key) : null)
  const [data, setData] = useState<T | null>(kept)
  const [current, setCurrent] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)
  const activeRef = useRef<typeof fetcher | null>(null)
  // What is held belongs to the last fetcher, as the changes of another worktree.
  const [source, setSource] = useState(() => fetcher)
  if (source !== fetcher) {
    setSource(() => fetcher)
    setData(kept())
    setCurrent(false)
    setError(null)
    setLoading(true)
  }
  const latestRef = useRef({ onAnswer, last })
  // Layout effects: an answer can come between a commit and its other effects.
  useLayoutEffect(() => { latestRef.current = { onAnswer, last } })
  useLayoutEffect(() => {
    activeRef.current = fetcher
    return () => { activeRef.current = null }
  }, [fetcher])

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
      const { onAnswer, last } = latestRef.current
      const lastAnswer = last?.answers.get(last.key)
      const next = lastAnswer ? keepEqual<T>(lastAnswer, answer) : answer
      last?.answers.set(last.key, next)
      setData(prev => keepEqual(prev, next))
      setCurrent(true)
      setError(null)
      onAnswer?.(answer)
    } catch (e) {
      if (outdated()) return
      setError(e instanceof Error ? e : new Error(String(e)))
    }
    setLoading(false)
  }), [fetcher])

  useSSERefresh(sseChannel ?? '', () => { void refresh() }, scope)

  useEffect(() => {
    void refresh()
    const id = setInterval(refresh, intervalMs)
    return () => clearInterval(id)
  }, [refresh, intervalMs])

  return { data, error, loading, current, refresh }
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
      const result = await postJson<ProviderUsage[]>('/usage/refresh', undefined, USAGE_LIMIT_MS)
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
  quotas: Record<string, ProviderUsage | null>
  use: (provider: string, name: string) => Promise<AccountUseResult>
  save: (provider: string) => Promise<void>
}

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
      list = await fetchJson<ProviderAccounts[]>('/accounts', AbortSignal.timeout(ACCOUNTS_READ_LIMIT_MS))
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
            error: { code: 'UNAVAILABLE', message: errorText(e) },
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

export function useSessionCounts() {
  const fetcher = useCallback((signal: AbortSignal) => fetchJson<SessionCounts>('/sessions/counts', signal), [])
  return usePolling(fetcher, 30_000, 'sessions')
}

export function fetchSessions(projectName?: string | null, signal?: AbortSignal): Promise<AgentSession[]> {
  return fetchJson(projectName ? `/sessions?project=${encodeURIComponent(projectName)}` : '/sessions', signal)
}

/** Of a session that is gone: a crash took it, so it can come back. */
export async function wasSessionLost(createdAt: string): Promise<boolean> {
  return (await fetchJson<{ lost: boolean }>(`/sessions/lost?createdAt=${encodeURIComponent(createdAt)}`)).lost
}

const keptSessions = lastAnswers<AgentSession[]>(KEPT_LISTS)

export function useSessions(projectName?: string | null, onAnswer?: (sessions: AgentSession[]) => void) {
  const fetcher = useCallback((signal: AbortSignal) => fetchSessions(projectName, signal), [projectName])
  return usePolling(fetcher, 30_000, 'sessions', { onAnswer, last: { answers: keptSessions, key: projectName ?? '' } })
}

const placeKey = (projectName: string | null, worktree?: string | null) => `${projectName}:${worktree ?? ''}`

/** Without the rows of open folders: a refresh brings them. */
const keptRoots = lastAnswers<FileNode[]>(KEPT_LISTS)

export function useFileTree(projectName: string | null, worktree?: string | null) {
  const key = placeKey(projectName, worktree)
  const [data, setData] = useState<FileNode[] | null>(() => keptRoots.get(key))
  const [error, setError] = useState<Error | null>(null)
  const loadedDirsRef = useRef(new Set<string>())
  /** Each optimistic change of the tree. A refresh that started before one is outdated. */
  const patchesRef = useRef(0)
  const activeRootRef = useRef<unknown>(null)
  const wtAbortRef = useRef<AbortController | null>(null)

  const loadRoot = useCallback(async (signal: AbortSignal) => {
    if (!projectName) { setData([]); return }
    try {
      const root = await fetchJson<FileNode[]>(appendWorktree(`/files/${encodeURIComponent(projectName)}`, worktree), signal)
      // A switch can come after the answer, and an abort does not stop this then.
      if (signal.aborted) return
      keptRoots.set(key, root)
      setData(root)
      setError(null)
      loadedDirsRef.current.clear()
    } catch (e) {
      if (signal.aborted) return
      setError(e instanceof Error ? e : new Error(String(e)))
    }
  }, [projectName, worktree, key])

  const mergeChildren = useCallback((dirPath: string, children: FileNode[]) => {
    setData(prev => {
      if (!prev) return prev
      return updateNodeChildren(prev, dirPath, children)
    })
  }, [])

  const expandDir = useCallback(async (dirPath: string) => {
    const outdated = () => activeRootRef.current !== loadRoot
    if (!projectName || outdated() || loadedDirsRef.current.has(dirPath)) return
    loadedDirsRef.current.add(dirPath)
    try {
      const children = await fetchJson<FileNode[]>(
        appendWorktree(`/files/${encodeURIComponent(projectName)}/children?dir=${encodeURIComponent(dirPath)}`, worktree),
        wtAbortRef.current?.signal,
      )
      // Leave `loadedDirs` alone: it belongs to the new worktree already.
      if (outdated()) return
      mergeChildren(dirPath, children)
    } catch (e) {
      if (outdated()) return
      console.warn(`useFileTree: failed to expand dir "${dirPath}"`, e)
      loadedDirsRef.current.delete(dirPath)
    }
  }, [projectName, worktree, loadRoot, mergeChildren])

  const reload = useCallback(async (signal: AbortSignal) => {
    if (!projectName || document.hidden || activeRootRef.current !== loadRoot) return
    const patches = patchesRef.current
    const outdated = () => signal.aborted || activeRootRef.current !== loadRoot || patches !== patchesRef.current

    try {
      const root = await fetchJson<FileNode[]>(appendWorktree(`/files/${encodeURIComponent(projectName)}`, worktree), signal)
      const known = new Set(loadedDirsRef.current)
      const results = await batchMap([...known], async (dirPath) => {
        if (outdated()) return null
        try {
          return { dirPath, children: await fetchJson<FileNode[]>(
            appendWorktree(`/files/${encodeURIComponent(projectName)}/children?dir=${encodeURIComponent(dirPath)}`, worktree),
            signal,
          ) }
        } catch {
          return null // Still in `loadedDirs`: the row stays open, and the folder can come back.
        }
      })
      if (outdated()) return
      keptRoots.set(key, root)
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
  }, [projectName, worktree, key, loadRoot])
  // eslint-disable-next-line react-hooks/refs
  const refreshExpanded = useMemo(() => coalesce(reload), [reload])

  // Replace the rows before the paint: a delete or a rename on a row of the old worktree would act
  // on the new one.
  useLayoutEffect(() => {
    const ac = new AbortController()
    wtAbortRef.current = ac
    activeRootRef.current = loadRoot
    const root = keptRoots.get(key)
    /* eslint-disable react-hooks/set-state-in-effect */
    setData(root)
    setError(null)
    /* eslint-enable react-hooks/set-state-in-effect */
    loadedDirsRef.current = withParents(openFolders(projectName, worktree))
    // A folder that opens in the kept rows keeps its rows only over a refresh.
    void (root || loadedDirsRef.current.size > 0 ? refreshExpanded() : loadRoot(ac.signal))
    return () => { ac.abort(); activeRootRef.current = null }
  }, [key, projectName, worktree, loadRoot, refreshExpanded])

  useSSERefresh('filetree', refreshExpanded, { project: projectName, worktree: worktree ?? null })

  useEffect(() => {
    const onForeground = () => { if (!document.hidden) void refreshExpanded() }
    window.addEventListener('focus', onForeground)
    const id = window.setInterval(() => { void refreshExpanded() }, FILE_TREE_FALLBACK_MS)
    return () => {
      window.removeEventListener('focus', onForeground)
      window.clearInterval(id)
    }
  }, [refreshExpanded])

  const clearLoadedDirs = useCallback(() => { loadedDirsRef.current.clear() }, [])

  const patchTree: typeof setData = useCallback((change) => {
    patchesRef.current++
    const root = typeof change === 'function' ? change(keptRoots.get(key)) : change
    if (root) keptRoots.set(key, root)
    setData(change)
  }, [key])

  return { data, error, refresh: refreshExpanded, expandDir, patchTree, clearLoadedDirs }
}

function childrenOf(nodes: FileNode[], dirPath: string): FileNode[] {
  const parent = nodes.find(node => node.path === dirPath || dirPath.startsWith(`${node.path}/`))
  if (!parent) return []
  return parent.path === dirPath ? parent.children ?? [] : childrenOf(parent.children ?? [], dirPath)
}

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

export async function addProject(name: string, path: string): Promise<void> {
  await postJson('/projects', { name, path })
}

export async function removeProject(name: string): Promise<void> {
  await write('DELETE', `${API}/projects/${encodeURIComponent(name)}`)
}

export async function reorderProjects(order: string[]): Promise<Project[]> {
  return postJson<Project[]>('/projects/reorder', { order })
}

export async function startSession(provider: SessionProvider, cwd: string, prompt?: string): Promise<string> {
  return (await postJson<{ name: string }>('/sessions/start', { provider, cwd, prompt })).name
}

/** The task shows the session from then on. */
export async function attachToTask(project: string, task: string, session: string): Promise<void> {
  await postJson(`/tasks/${encodeURIComponent(project)}/${encodeURIComponent(task)}/agents`, { session })
}

/** `reused`: the worktree or its branch was there before. */
export function createWorktree(project: string, name: string): Promise<{ id: string; reused: boolean }> {
  return postJson(`/worktrees/${encodeURIComponent(project)}`, { name }, WORKTREE_LIMIT_MS)
}

/** `folderGone`: it goes on in the main folder, because the folder of `entry` was deleted. */
export function resumeSession(entry: Pick<HistorySession, 'provider' | 'id' | 'cwd'>, name: string): Promise<{ name: string; folderGone: boolean }> {
  return postJson('/sessions/start', { provider: entry.provider, name, cwd: entry.cwd, resumeId: entry.id })
}

export async function continueSession(name: string, provider: SessionProvider): Promise<string> {
  return (await postJson<{ name: string }>(`/sessions/${encodeURIComponent(name)}/continue`, { provider })).name
}

/** False when a dialog of the provider waits for the user. */
export async function sessionStarted(name: string): Promise<boolean> {
  return (await fetchJson<{ takesInput: boolean }>(`/sessions/${encodeURIComponent(name)}/started`)).takesInput
}

const chatPath = (name: string, agent?: string) =>
  `/sessions/${encodeURIComponent(name)}${agent === undefined ? '' : `/subagents/${encodeURIComponent(agent)}`}/chat`

export function fetchChatPage(
  name: string, cursor: { before: number; large?: 1 } | { after: number } | null, signal: AbortSignal, agent?: string,
): Promise<ChatPage & { live: LiveTurn | null }> {
  const query = cursor ? `?${new URLSearchParams(Object.entries(cursor).map(([k, v]) => [k, String(v)]))}` : ''
  return fetchChatJson<ChatPage & { live: LiveTurn | null }>(`${chatPath(name, agent)}${query}`, signal)
}

export function fetchSubagentSteps(name: string, agents: string[], signal: AbortSignal): Promise<Record<string, string>> {
  return fetchChatJson<Record<string, string>>(`/sessions/${encodeURIComponent(name)}/subagent-steps?${new URLSearchParams(agents.map(agent => ['agent', agent]))}`, signal)
}

export async function sendToSession(name: string, text: string, images: string[]): Promise<void> {
  await sureWrite(`${API}/sessions/${encodeURIComponent(name)}/send`, { text, images }, SESSION_LIMIT_MS + images.length * SEND_IMAGE_LIMIT_MS)
}

/** Into its empty input box, and not sent. */
export const draftToTerminal = (name: string, text: string): Promise<void> =>
  postJson(`/sessions/${encodeURIComponent(name)}/send`, { text, draft: true }, SESSION_LIMIT_MS)

export async function uploadImage(image: Blob): Promise<string> {
  return (await write<{ name: string }>('POST', `${API}/uploads`, image, UPLOAD_LIMIT_MS)).data.name
}

/** The path on the computer of the agent. */
export async function uploadFile(file: File): Promise<string> {
  return (await write<{ path: string }>('POST', `${API}/uploads/files?name=${encodeURIComponent(file.name)}`, file, UPLOAD_LIMIT_MS)).data.path
}

export const uploadUrl = (name: string): string => `${API}/uploads/${encodeURIComponent(name)}`

/** `agent` is the subagent whose log it is. */
export interface ChatLogRef { handle: string; logId: string; agent?: string }

const ofAgent = (agent: string | undefined): string => (agent === undefined ? '' : `?${new URLSearchParams({ agent })}`)

/** `key` is that of the item in the transcript `logId`. */
export const chatImageUrl = ({ handle, logId, agent }: ChatLogRef, key: string, index: number): string =>
  `${API}/sessions/${encodeURIComponent(handle)}/chat-images/${encodeURIComponent(logId)}/${Number.parseInt(key, 10)}/${index}${ofAgent(agent)}`

/** All of a text that the page has cut. */
export async function fetchChatText({ handle, logId, agent }: ChatLogRef, key: string, part: 'input' | 'text' | 'diff'): Promise<string> {
  const res = await fetch(`${API}/sessions/${encodeURIComponent(handle)}/chat-texts/${encodeURIComponent(logId)}/${key.replace(':', '/')}/${part}${ofAgent(agent)}`, { signal: AbortSignal.timeout(SESSION_LIMIT_MS) })
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`)
  return res.text()
}

const CONTINUE_LIMIT_MS = 5 * 60_000

export const continueStopped = (sessions: string[]): Promise<void> =>
  postJson('/sessions/continue-stopped', { sessions }, CONTINUE_LIMIT_MS)

/** `inputHeld`: the input box of the terminal holds text after the stop. */
export function interruptSession(name: string): Promise<{ inputHeld: boolean }> {
  return sureWrite(`${API}/sessions/${encodeURIComponent(name)}/interrupt`, undefined, SESSION_LIMIT_MS)
}

export async function fetchMenu(name: string): Promise<OpenMenu | null> {
  return (await fetchChatJson<{ menu: OpenMenu | null }>(`/sessions/${encodeURIComponent(name)}/menu`, new AbortController().signal)).menu
}

/** Deletes `text` from the input box of the terminal. `waiting`: all messages that wait, joined. */
export async function takeBack(name: string, text: string, waiting: boolean): Promise<void> {
  await sureWrite(`${API}/sessions/${encodeURIComponent(name)}/take-back`, { text, waiting }, SESSION_LIMIT_MS)
}

/** Undefined: the terminal does not say it now. */
export async function fetchMode(name: string, signal: AbortSignal): Promise<SessionContext['mode']> {
  return (await fetchJson<{ mode?: SessionContext['mode'] }>(`/sessions/${encodeURIComponent(name)}/mode`, signal)).mode
}

export async function closeMenu(name: string): Promise<void> {
  await postJson(`/sessions/${encodeURIComponent(name)}/close-menu`, undefined, SESSION_LIMIT_MS)
}

export function fetchModelChoices(name: string, signal: AbortSignal): Promise<ModelChoices> {
  return fetchJson<ModelChoices>(`/sessions/${encodeURIComponent(name)}/models`, signal)
}

export async function setSessionModel(name: string, model: string, effort: string): Promise<void> {
  await postJson(`/sessions/${encodeURIComponent(name)}/model`, { model, effort }, SESSION_LIMIT_MS)
}

export function fetchComposerCatalog(name: string, signal: AbortSignal): Promise<ComposerCatalog> {
  return fetchJson<ComposerCatalog>(`/sessions/${encodeURIComponent(name)}/composer`, signal)
}

export function fetchSessionFiles(name: string, signal: AbortSignal): Promise<SearchEntry[]> {
  return fetchJson<SearchEntry[]>(`/sessions/${encodeURIComponent(name)}/files`, signal)
}

export async function fetchSuggestion(name: string, signal: AbortSignal): Promise<string | null> {
  return (await fetchChatJson<{ text: string | null }>(`/sessions/${encodeURIComponent(name)}/suggestion`, signal)).text
}

const PERMISSION_KINDS: Record<PromptPermission['kind'], true> = { command: true, write: true, edit: true, patch: true, plan: true }

/** The server can be newer than this page: a permission of a kind that is not known here is left out. */
export async function fetchPrompt(name: string, signal: AbortSignal): Promise<ChatPrompt | null> {
  const { prompt } = await fetchChatJson<{ prompt: ChatPrompt | null }>(`/sessions/${encodeURIComponent(name)}/prompt`, signal)
  if (!prompt?.permission || Object.hasOwn(PERMISSION_KINDS, prompt.permission.kind)) return prompt
  return { ...prompt, permission: undefined, reason: 'This page does not know this kind of request. Reload the page, or answer in Terminal.' }
}

/** To send the same answer again is safe: it goes out once. */
export async function answerPrompt(name: string, id: string, reply: PromptReply | { show: true }): Promise<void> {
  await sureWrite(`${API}/sessions/${encodeURIComponent(name)}/answer`, { id, ...reply }, SESSION_LIMIT_MS)
}

/** `provider` is that of the row: a shell is closed complete, and of an agent only the agent. */
export async function closeSession(name: string, provider: string): Promise<void> {
  await postJson(`/sessions/${encodeURIComponent(name)}/close`, { provider }, SESSION_LIMIT_MS)
}

export async function renameSession(name: string, newName: string): Promise<void> {
  await postJson(`/sessions/${encodeURIComponent(name)}/rename`, { name: newName }, SESSION_LIMIT_MS)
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
  return (await write<{ revision: number }>('PUT', `${API}${appendWorktree(`/files/${encodeURIComponent(projectName)}/content?path=${encodeURIComponent(filePath)}`, worktree)}`, { content, baseRevision })).data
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

/** To the trash, with an id for `restoreFile`. Without a trash it throws an `ApiError` with `noTrash` and `entry` in its
 * body, and only that `entry` as `forever` deletes it. */
export async function deleteFile(projectName: string, path: string, worktree: string | null | undefined, forever?: string): Promise<{ undo?: string }> {
  return postJson(appendWorktree(`/files/${encodeURIComponent(projectName)}/delete`, worktree), { path, forever })
}

export async function restoreFile(projectName: string, id: string, worktree?: string | null): Promise<void> {
  await postJson(appendWorktree(`/files/${encodeURIComponent(projectName)}/restore`, worktree), { id })
}

export async function revealInFinder(projectName: string, path: string, worktree?: string | null): Promise<void> {
  await postJson(appendWorktree(`/files/${encodeURIComponent(projectName)}/reveal`, worktree), { path })
}

export interface BrowseEntry {
  name: string
  path: string
  isGit: boolean
}

export async function browseDirs(prefix: string): Promise<BrowseEntry[]> {
  const res = await fetchJson<{ entries: BrowseEntry[] }>(`/browse?prefix=${encodeURIComponent(prefix)}`)
  return res.entries
}

export interface GitStatusResponse {
  changes: GitChange[]
  stale: boolean
  noRepo?: boolean
  stats?: { added: number; deleted: number }
}

const keptGitStatus = lastAnswers<GitStatusResponse>(KEPT_LISTS)

export function useGitStatus(projectName: string | null, worktree?: string | null) {
  const fetcher = useCallback(
    (signal: AbortSignal) => projectName ? fetchJson<GitStatusResponse>(appendWorktree(`/git/${encodeURIComponent(projectName)}/status`, worktree), signal) : Promise.resolve({ changes: [], stale: false }),
    [projectName, worktree]
  )
  return usePolling(fetcher, 30_000, 'git', {
    scope: { project: projectName, worktree: worktree ?? null },
    last: { answers: keptGitStatus, key: placeKey(projectName, worktree) },
  })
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

export interface Commit { hash: string; subject: string }

/** Without a base it is the default branch. */
export async function fetchGitCompare(projectName: string, base: string | null, compare: string, worktree?: string | null): Promise<{ base: string; files: GitChange[]; stats: { added: number; deleted: number }; commits: Commit[] }> {
  const refs = `compare=${encodeURIComponent(compare)}${base === null ? '' : `&base=${encodeURIComponent(base)}`}`
  return fetchJson(appendWorktree(`/git/${encodeURIComponent(projectName)}/compare?${refs}`, worktree))
}
