import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from 'react'
import { useSSERefresh } from './useSSE'
import { API, appendWorktree } from './useApi'
import { toast } from 'sonner'
import { ApiError, assertOk } from '../lib/apiError'
import { NoAnswerError, toastFailure, write as send } from '../lib/write'
import { offerCopy } from '../lib/offerCopy'
import {
  type FileState,
  type PersistedDraftsByWorktree,
  isFileTab,
  defaultFileState,
} from './workspaceTypes'
import { isBinaryPreviewFile } from '../lib/binaryFiles'
import { coalesceEach } from '../lib/refresh'
import { fileTransition, reconcileFile, type FileEvent } from './fileStateMachine'

type Files = Record<string, FileState>

const EMPTY_FILES: Files = {}

const OPEN_FILES_FALLBACK_MS = 60_000

async function fetchContent(
  project: string,
  path: string,
  worktree?: string | null,
  signal?: AbortSignal,
): Promise<{ content: string; revision: number; readOnly?: boolean } | null> {
  const res = await fetch(
    `${API}${appendWorktree(`/files/${encodeURIComponent(project)}/content?path=${encodeURIComponent(path)}`, worktree)}`,
    signal ? { signal } : undefined,
  )
  if (res.status === 404) return null
  await assertOk(res)
  return res.json()
}

const slotOf = (worktreeKey: string, path: string) => JSON.stringify([worktreeKey, path])

const saveToast = (path: string) => `save:${path}`

const UNDO_ACCEPT_MS = 8000

/** A `draft` also covers a dirty file that was deleted on disk. */
const isUnsaved = (state: FileState) =>
  state.draft != null || state.status === 'dirty' || state.status === 'saving' || state.status === 'conflict'

export function useFileState(
  projectName: string,
  projectPath: string,
  worktree: string | null | undefined,
  initialDraftsByWorktree: PersistedDraftsByWorktree,
  initialOpenTabs: string[],
  openTabsRef: { readonly current: string[] },
) {
  // One bucket for each worktree, by absolute path; the primary has the project path.
  const worktreeKey = worktree ?? projectPath

  // Seed EVERY bucket: a save of a bucket that is not complete would delete its other drafts.
  const [filesByWorktree, setFilesByWorktree] = useState<Record<string, Files>>(() => {
    const out: Record<string, Files> = {}
    for (const [key, bucket] of Object.entries(initialDraftsByWorktree)) {
      const restored: Files = {}
      for (const [path, entry] of Object.entries(bucket)) {
        restored[path] = {
          serverContent: null,
          serverRevision: null,
          draft: entry.draft,
          baseRevision: entry.baseRevision,
          viewportLine: entry.viewportLine,
          status: entry.draft != null ? 'dirty' : 'clean',
          editedAt: entry.updatedAt,
          loadError: null,
        }
      }
      out[key] = restored
    }
    return out
  })

  const files = useMemo(() => filesByWorktree[worktreeKey] ?? EMPTY_FILES, [filesByWorktree, worktreeKey])

  const projectRef = useRef(projectName)
  const worktreeRef = useRef(worktree)
  const worktreeKeyRef = useRef(worktreeKey)
  const filesRef = useRef(files)
  // The whole store, for the flush: a save can end in a worktree that is not on screen any more.
  const filesByWorktreeRef = useRef(filesByWorktree)
  // Not a passive effect: a Save handler must see the last draft.
  useLayoutEffect(() => {
    projectRef.current = projectName
    worktreeRef.current = worktree
    worktreeKeyRef.current = worktreeKey
    filesRef.current = files
    filesByWorktreeRef.current = filesByWorktree
  })

  const setFilesIn = useCallback((key: string, updater: (prev: Files) => Files) => {
    setFilesByWorktree(prev => {
      const bucket = prev[key] ?? EMPTY_FILES
      const next = updater(bucket)
      return next === bucket ? prev : { ...prev, [key]: next }
    })
  }, [])
  const setActiveFiles = useCallback((updater: (prev: Files) => Files) => {
    setFilesIn(worktreeKeyRef.current, updater)
  }, [setFilesIn])

  const wtAbortRef = useRef<AbortController | null>(null)
  // An accept must complete in its worktree also after a switch, so only an unmount aborts it.
  const lifeAbortRef = useRef<AbortController | null>(null)
  if (lifeAbortRef.current == null) lifeAbortRef.current = new AbortController()
  useEffect(() => () => lifeAbortRef.current?.abort(), [])

  const recordLoadError = useCallback((path: string, err: unknown) => {
    const status = err instanceof ApiError ? err.status : 0
    const message = err instanceof ApiError ? err.message : 'Failed to load file'
    setActiveFiles(prev => {
      const existing = prev[path] ?? defaultFileState()
      return { ...prev, [path]: fileTransition(existing, { type: 'LOAD_ERROR', status, message }) }
    })
  }, [setActiveFiles])

  /** The saves of each file that are done. A read that began before one can have the old text. */
  const savesRef = useRef(new Map<string, number>())
  const readFileRef = useRef<(path: string) => Promise<void>>(async () => {})
  const loadFile = useCallback(async (path: string, limit: AbortSignal) => {
    const visit = wtAbortRef.current?.signal // Not the key alone: the user can switch away and back.
    const outdated = () => limit.aborted || visit?.aborted || worktreeKeyRef.current !== worktreeKey
    if (outdated()) return
    const slot = slotOf(worktreeKey, path)
    const saves = savesRef.current.get(slot)
    const read = new AbortController()
    for (const end of [limit, visit]) end?.addEventListener('abort', () => read.abort(), { signal: read.signal })
    try {
      const result = await fetchContent(projectName, path, worktree, read.signal)
      if (outdated()) return
      if (saves !== savesRef.current.get(slot)) return void readFileRef.current(path)
      if (result && filesRef.current[path]?.draft === result.content) toast.dismiss(saveToast(path))
      setActiveFiles(prev => {
        const next = reconcileFile(prev[path], result)
        return next === prev[path] ? prev : { ...prev, [path]: next }
      })
    } catch (err) {
      if (!outdated()) recordLoadError(path, err)
    } finally {
      read.abort() // Takes its listeners off the visit.
    }
  }, [projectName, worktree, worktreeKey, recordLoadError, setActiveFiles])

  // Each file has one read at a time, so that a late answer never replaces a newer one.
  // eslint-disable-next-line react-hooks/refs
  const readFile = useMemo(() => coalesceEach(loadFile), [loadFile])
  useLayoutEffect(() => { readFileRef.current = readFile })

  const firstHydrate = useRef(true)
  useEffect(() => {
    const ac = new AbortController()
    wtAbortRef.current = ac
    const source = firstHydrate.current ? initialOpenTabs : openTabsRef.current
    firstHydrate.current = false

    source.filter(t => isFileTab(t) && !isBinaryPreviewFile(t)).forEach(path => { void readFile(path) })
    return () => ac.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worktree])

  const refetchOpenFiles = useCallback(() => {
    if (document.hidden) return
    openTabsRef.current.filter(t => isFileTab(t) && !isBinaryPreviewFile(t)).forEach(path => { void readFile(path) })
  }, [openTabsRef, readFile])

  // A file can be a link to a place that no signal of this project covers.
  useEffect(() => {
    const id = setInterval(refetchOpenFiles, OPEN_FILES_FALLBACK_MS)
    return () => clearInterval(id)
  }, [refetchOpenFiles])

  // Not `git` too: each change on disk would then read every open tab two times.
  useSSERefresh('filetree', refetchOpenFiles, { project: projectName, worktree: worktree ?? null })

  // The signature is JSON, because a path can hold each separator. The Sets keep their identity
  // while the members are the same.
  const { dirtySig, conflictSig } = useMemo(() => {
    const dirty: string[] = []
    const conflict: string[] = []
    for (const [path, state] of Object.entries(files)) {
      if (isUnsaved(state)) dirty.push(path)
      if (state.status === 'conflict') conflict.push(path)
    }
    dirty.sort()
    conflict.sort()
    return { dirtySig: JSON.stringify(dirty), conflictSig: JSON.stringify(conflict) }
  }, [files])

  const dirtyTabs = useMemo(() => new Set<string>(JSON.parse(dirtySig) as string[]), [dirtySig])
  const conflictTabs = useMemo(() => new Set<string>(JSON.parse(conflictSig) as string[]), [conflictSig])

  const fetchForTab = useCallback((path: string) => { void readFileRef.current(path) }, [])

  /** A buffer with unsaved work stays, also when no tab shows it. */
  const gcBuffers = useCallback((keepPaths: ReadonlySet<string>) => {
    setActiveFiles(prev => {
      let changed = false
      const next: Files = {}
      for (const [path, state] of Object.entries(prev)) {
        if (keepPaths.has(path) || isUnsaved(state)) next[path] = state
        else changed = true
      }
      return changed ? next : prev
    })
  }, [setActiveFiles])

  /** The worktree of the rename can be in the background when the answer comes. */
  const retargetFile = useCallback((oldPath: string, newPath: string, wt: string | null) => {
    setFilesIn(wt ?? projectPath, prev => {
      const next = { ...prev }
      let changed = false
      for (const key of Object.keys(prev)) {
        if (key === oldPath) {
          next[newPath] = prev[key]
          delete next[key]
          changed = true
        } else if (key.startsWith(oldPath + '/')) {
          const newKey = newPath + key.slice(oldPath.length)
          next[newKey] = prev[key]
          delete next[key]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [setFilesIn, projectPath])

  /** An unsaved text stays: its tab then offers a save that creates the file again. */
  const removeFilesUnder = useCallback((path: string, wt: string | null) => {
    setFilesIn(wt ?? projectPath, prev => {
      const next = { ...prev }
      let changed = false
      for (const key of Object.keys(prev)) {
        if ((key === path || key.startsWith(path + '/')) && !isUnsaved(prev[key])) {
          delete next[key]
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [setFilesIn, projectPath])

  /** Not a later text of the same file. */
  const dropDraft = useCallback((path: string, wt: string, draft: string) => {
    setFilesIn(wt, prev => {
      if (prev[path]?.draft !== draft) return prev
      const { [path]: _, ...rest } = prev
      return rest
    })
  }, [setFilesIn])

  const updateDraft = useCallback((path: string, draft: string) => {
    setActiveFiles(prev => {
      const existing = prev[path] ?? defaultFileState()
      const next = fileTransition(existing, { type: 'EDIT', draft, editedAt: Date.now() })
      return { ...prev, [path]: next }
    })
  }, [setActiveFiles])

  const updateViewport = useCallback((path: string, line: number) => {
    setActiveFiles(prev => {
      const existing = prev[path]
      if (!existing) return { ...prev, [path]: { ...defaultFileState(), viewportLine: line } }
      if (existing.viewportLine === line) return prev
      return { ...prev, [path]: { ...existing, viewportLine: line } }
    })
  }, [setActiveFiles])

  // The last write of each path in flight, with the revision that it leaves on disk. The next write
  // of that path waits for it and continues from there.
  const writesRef = useRef(new Map<string, Promise<number | null>>())

  const write = useCallback(async (path: string, content: string, force: boolean): Promise<{ conflict: boolean }> => {
    const project = projectRef.current
    // Captured one time: the result belongs to this worktree, also after a switch.
    const wt = worktreeRef.current
    const key = wt ?? projectPath
    const dispatch = (event: FileEvent) => setFilesIn(key, prev => {
      const s = prev[path]
      return s ? { ...prev, [path]: fileTransition(s, event) } : prev
    })
    const loaded = filesByWorktreeRef.current[key]?.[path]
    // The user must choose first: Keep Mine (a forced save) or Accept Disk.
    if (loaded?.status === 'conflict' && !force) return { conflict: true }
    const slot = slotOf(key, path)
    const previous = writesRef.current.get(slot)

    const put = async (): Promise<{ conflict: boolean; revision: number | null }> => {
      const written = previous ? await previous : null
      try {
        const baseRevision = force ? undefined : written ?? loaded?.baseRevision ?? undefined
        const { status, data: { revision } } = await send<{ revision: number }>(
          'PUT', `${API}${appendWorktree(`/files/${encodeURIComponent(project)}/content?path=${encodeURIComponent(path)}`, wt)}`, { content, baseRevision },
        )
        savesRef.current.set(slot, (savesRef.current.get(slot) ?? 0) + 1)
        dispatch({ type: 'SAVE_SUCCESS', content, revision })
        toast.dismiss(saveToast(path))
        if (status === 201) toast.success(`${path} was deleted on disk. The save created it again.`)
        return { conflict: false, revision }
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          dispatch({ type: 'SAVE_CONFLICT' })
          toast.dismiss(saveToast(path))
          return { conflict: true, revision: written }
        }
        dispatch({ type: 'SAVE_ERROR' })
        // A read can have shown the saved text on disk before the answer was given up.
        const now = filesByWorktreeRef.current[key]?.[path]
        if (err instanceof NoAnswerError && now?.serverContent === content) return { conflict: false, revision: now.baseRevision }
        toastFailure(`save ${path}`, err, saveToast(path))
        return { conflict: false, revision: written }
      }
    }

    dispatch({ type: 'SAVE_START' })
    const result = put()
    const written = result.then(r => r.revision)
    writesRef.current.set(slot, written)
    const { conflict } = await result
    if (writesRef.current.get(slot) === written) writesRef.current.delete(slot)
    return { conflict }
  }, [setFilesIn, projectPath])

  const save = useCallback((path: string, content: string) => write(path, content, false), [write])
  const forceSave = useCallback(async (path: string, content: string) => { await write(path, content, true) }, [write])

  const acceptDisk = useCallback((path: string, offerUndo = false) => {
    const project = projectRef.current
    const wt = worktreeRef.current
    const key = wt ?? projectPath
    const signal = lifeAbortRef.current?.signal
    const cached = filesByWorktreeRef.current[key]?.[path]
    const acceptEditedAt = cached?.editedAt ?? 0
    if (offerUndo && cached?.draft != null) {
      const { draft, baseRevision } = cached
      const id = `accept:${key}:${path}`
      toast.message(`Discarded your edits of ${path}`, {
        id,
        duration: UNDO_ACCEPT_MS,
        action: {
          label: 'Undo',
          onClick: () => {
            const now = filesByWorktreeRef.current[key]?.[path]
            if (now?.editedAt !== acceptEditedAt) {
              offerCopy(now ? `${path} has newer edits` : `${path} is not open any more`, draft)
              return
            }
            setFilesIn(key, prev => prev[path]
              ? { ...prev, [path]: fileTransition(prev[path], { type: 'UNDO_ACCEPT', draft, baseRevision, editedAt: Date.now() }) }
              : prev)
          },
        },
      })
      signal?.addEventListener('abort', () => toast.dismiss(id), { once: true })
    }
    const cachedContent = cached?.serverContent ?? null
    const cachedRevision = cached?.serverRevision ?? null
    const usedCached = cached?.status === 'conflict'
      && cached.serverContent != null
      && cached.serverRevision != null
      && cached.serverRevision !== cached.baseRevision
    if (usedCached) {
      setFilesIn(key, prev => {
        const existing = prev[path] ?? defaultFileState()
        return { ...prev, [path]: fileTransition(existing, { type: 'ACCEPT_DISK', content: cachedContent!, revision: cachedRevision!, readOnly: existing.readOnly }) }
      })
    }
    const slot = slotOf(key, path)
    const saves = savesRef.current.get(slot)
    fetchContent(project, path, wt, signal).then(result => {
      if (signal?.aborted || saves !== savesRef.current.get(slot)) return
      setFilesIn(key, prev => {
        const existing = prev[path] ?? defaultFileState()
        const stillCachedAccept = usedCached
          && existing.draft == null
          && existing.status === 'clean'
          && existing.editedAt === acceptEditedAt
          && existing.serverContent === cachedContent
          && existing.serverRevision === cachedRevision
          && existing.baseRevision === cachedRevision
        if (!result) {
          return stillCachedAccept
            ? { ...prev, [path]: fileTransition(existing, { type: 'SERVER_MISSING' }) }
            : prev
        }
        const event = (usedCached ? stillCachedAccept : existing.editedAt === acceptEditedAt)
          ? { type: 'ACCEPT_DISK' as const, content: result.content, revision: result.revision, readOnly: result.readOnly }
          : { type: 'SERVER_SYNC' as const, content: result.content, revision: result.revision, readOnly: result.readOnly }
        return { ...prev, [path]: fileTransition(existing, event) }
      })
    }).catch(err => {
      if (err?.name === 'AbortError' || signal?.aborted) return
      setFilesIn(key, prev => {
        const existing = prev[path]
        if (!existing) return prev
        const stillCachedAccept = usedCached
          && existing.draft == null
          && existing.status === 'clean'
          && existing.editedAt === acceptEditedAt
          && existing.serverContent === cachedContent
          && existing.serverRevision === cachedRevision
          && existing.baseRevision === cachedRevision
        if (!stillCachedAccept) return prev
        const status = err instanceof ApiError ? err.status : 0
        const message = err instanceof ApiError ? err.message : 'Failed to load file'
        return { ...prev, [path]: fileTransition(existing, { type: 'LOAD_ERROR', status, message }) }
      })
      console.warn(`acceptDisk: failed to refresh "${path}"`, err)
    })
  }, [setFilesIn, projectPath])

  return {
    files,
    filesRef,
    filesByWorktree,
    filesByWorktreeRef,
    dirtyTabs,
    conflictTabs,
    gcBuffers,
    fetchForTab,
    retargetFile,
    removeFilesUnder,
    dropDraft,
    updateDraft,
    updateViewport,
    save,
    forceSave,
    acceptDisk,
  }
}
