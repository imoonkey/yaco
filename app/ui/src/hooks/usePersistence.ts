import { useState, useCallback, useRef, useEffect } from 'react'
import { toast } from 'sonner'
import { store } from '../lib/storage'
import {
  type PersistedState,
  type PersistedDraftsByWorktree,
  type PersistedDraftEntry,
  type WorkspaceLayout,
  type WorkspacePanelLayout,
  type EditorView,
  DEFAULT_LAYOUT,
  isFileTab,
  layoutKey,
  draftsKey,
  loadStoredSize,
  dedupeTabs,
} from './workspaceTypes'
import {
  defaultWorkspacePanelLayout, normalizeLayout,
  migrateTreeToGroups, mapEditorMru,
  editorInstancesInOrder, terminalInstancesInOrder,
  asRecord, centerOf, findGroup, firstCenterGroupId, groupOf, sidebarVisibility,
} from '../workspace/panelLayoutModel'

function defaultPersistedState(): PersistedState {
  const panelLayout = defaultWorkspacePanelLayout()
  return {
    terminalBindings: {},
    editorMru: [],
    terminalMru: [],
    activeGroupId: firstCenterGroupId(centerOf(panelLayout.desktop)) ?? '',
    mobilePane: 'files',
    layout: { ...DEFAULT_LAYOUT },
    recentFiles: [],
    panelLayout,
  }
}

function isGroupShapeTree(node: unknown): boolean {
  const raw = asRecord(node)
  if (raw.kind === 'leaf') return raw.panel !== 'editor' && raw.panel !== 'terminal'
  if (raw.kind === 'tabs') return Array.isArray(raw.tabs)
  if (raw.kind === 'split') {
    const children = Array.isArray(raw.children) ? raw.children : []
    return children.every((c) => isGroupShapeTree(asRecord(c).node))
  }
  return false
}

function parseFlatLayout(pl: Record<string, unknown>): WorkspaceLayout {
  return {
    showSidebar: typeof pl.showSidebar === 'boolean' ? pl.showSidebar : DEFAULT_LAYOUT.showSidebar,
    showRightPanel: typeof pl.showRightPanel === 'boolean' ? pl.showRightPanel : DEFAULT_LAYOUT.showRightPanel,
    showProjects: typeof pl.showProjects === 'boolean' ? pl.showProjects : DEFAULT_LAYOUT.showProjects,
    showExplorer: typeof pl.showExplorer === 'boolean' ? pl.showExplorer : DEFAULT_LAYOUT.showExplorer,
    showSessions: typeof pl.showSessions === 'boolean' ? pl.showSessions : DEFAULT_LAYOUT.showSessions,
    showChanges: typeof pl.showChanges === 'boolean' ? pl.showChanges : DEFAULT_LAYOUT.showChanges,
    showTextSearch: typeof pl.showTextSearch === 'boolean' ? pl.showTextSearch : DEFAULT_LAYOUT.showTextSearch,
    autocompleteEnabled: typeof pl.autocompleteEnabled === 'boolean' ? pl.autocompleteEnabled : DEFAULT_LAYOUT.autocompleteEnabled,
    leftSize: loadStoredSize(pl.leftSize, DEFAULT_LAYOUT.leftSize),
    rightSize: loadStoredSize(pl.rightSize, DEFAULT_LAYOUT.rightSize),
    explorerSize: loadStoredSize(pl.explorerSize, DEFAULT_LAYOUT.explorerSize),
    searchSize: loadStoredSize(pl.searchSize, DEFAULT_LAYOUT.searchSize),
    changesSize: loadStoredSize(pl.changesSize, DEFAULT_LAYOUT.changesSize),
    sessionSize: loadStoredSize(pl.sessionSize, DEFAULT_LAYOUT.sessionSize),
    projectSize: loadStoredSize(pl.projectSize, DEFAULT_LAYOUT.projectSize),
  }
}

function parseEditorView(raw: unknown): EditorView {
  const r = asRecord(raw)
  const openTabs = dedupeTabs(Array.isArray(r.openTabs)
    ? (r.openTabs as unknown[]).filter((t): t is string => typeof t === 'string' && !t.startsWith('\0'))
    : [])
  const activeTab = typeof r.activeTab === 'string' && openTabs.includes(r.activeTab) ? r.activeTab : (openTabs[0] ?? null)
  const previewTab = typeof r.previewTab === 'string' && openTabs.includes(r.previewTab) ? r.previewTab : null
  return { openTabs, activeTab, previewTab }
}

function parseOldViews(parsed: Record<string, unknown>): Record<string, EditorView> {
  if (parsed.editorViews && typeof parsed.editorViews === 'object') {
    const out: Record<string, EditorView> = {}
    for (const [id, v] of Object.entries(parsed.editorViews as Record<string, unknown>)) out[id] = parseEditorView(v)
    return out
  }
  return { editor: parseEditorView(parsed) }
}

function parseMru(raw: unknown, liveIds: ReadonlySet<string>): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of raw) {
    if (typeof id === 'string' && liveIds.has(id) && !seen.has(id)) { seen.add(id); out.push(id) }
  }
  return out
}

function parseTerminalBindings(raw: unknown, orderedTerminalIds: string[]): Record<string, string> {
  const r = asRecord(raw)
  const seenSessions = new Set<string>()
  const out: Record<string, string> = {}
  for (const id of orderedTerminalIds) {
    const session = r[id]
    if (typeof session === 'string' && session && !seenSessions.has(session)) {
      seenSessions.add(session)
      out[id] = session
    }
  }
  return out
}

function syntheticOldTree(hasTerminal: boolean): Record<string, unknown> {
  const children: unknown[] = [
    { basis: 220, node: { kind: 'split', id: 'dock', axis: 'col', children: [
      { basis: 120, node: { kind: 'leaf', id: 'projects', panel: 'projects' } },
      { grow: true, node: { kind: 'leaf', id: 'files', panel: 'files' } },
      { basis: 150, node: { kind: 'leaf', id: 'changes', panel: 'changes' } },
    ] } },
    { grow: true, node: { kind: 'tabs', id: 'main', active: 'editor', panels: ['editor'] } },
  ]
  if (hasTerminal) children.push({ node: { kind: 'leaf', id: 'terminal', panel: 'terminal' } })
  children.push({ basis: 280, node: { kind: 'leaf', id: 'sessions', panel: 'sessions' } })
  return { kind: 'split', id: 'root', axis: 'row', children }
}

type LoadedTree = {
  panelLayout: WorkspacePanelLayout
  terminalBindings: Record<string, string>
  editorMru: string[]
  terminalMru: string[]
  activeGroupId: string
}

function loadGroupBlob(parsed: Record<string, unknown>, stored: Record<string, unknown>): LoadedTree {
  const panelLayout = normalizeLayout(stored)
  const tree = panelLayout.desktop
  const editorIds = new Set(editorInstancesInOrder(tree))
  const terminalOrder = terminalInstancesInOrder(tree)
  const storedActive = typeof parsed.activeGroupId === 'string' ? parsed.activeGroupId : ''
  const activeGroupId = findGroup(tree, storedActive) ? storedActive : (firstCenterGroupId(centerOf(tree)) ?? '')
  return {
    panelLayout,
    terminalBindings: parseTerminalBindings(parsed.terminalBindings, terminalOrder),
    editorMru: parseMru(parsed.editorMru, editorIds),
    terminalMru: parseMru(parsed.terminalMru, new Set(terminalOrder)),
    activeGroupId,
  }
}

function migrateOldBlob(parsed: Record<string, unknown>): LoadedTree {
  const stored = asRecord(parsed.panelLayout)
  const isV1 = stored.version === 1
  const activeSession = typeof parsed.activeSession === 'string' ? parsed.activeSession : ''

  const oldTree = isV1 && stored.desktop ? stored.desktop : syntheticOldTree(!!activeSession)
  const oldViews = parseOldViews(parsed)
  const { tree: migratedTree, idMap } = migrateTreeToGroups(oldTree, oldViews)

  const panelState = isV1 ? stored.panelState : {}
  const panelLayout = normalizeLayout({
    version: 1,
    desktop: migratedTree,
    mobile: isV1 ? stored.mobile : undefined,
    panelState,
  })
  const tree = panelLayout.desktop
  const editorIds = new Set(editorInstancesInOrder(tree))
  const terminalOrder = terminalInstancesInOrder(tree)

  const oldMru = Array.isArray(parsed.editorMru) ? parsed.editorMru : Object.keys(oldViews)
  const editorMru = mapEditorMru(oldMru, idMap).filter((id) => editorIds.has(id))

  let terminalBindings: Record<string, string>
  if (parsed.terminalBindings && typeof parsed.terminalBindings === 'object') {
    terminalBindings = parseTerminalBindings(parsed.terminalBindings, terminalOrder)
  } else if (activeSession && terminalOrder.includes('terminal')) {
    terminalBindings = { terminal: activeSession }
  } else {
    terminalBindings = {}
  }

  const terminalMru = Array.isArray(parsed.terminalMru)
    ? parseMru(parsed.terminalMru, new Set(terminalOrder))
    : (terminalBindings.terminal ? ['terminal'] : [])

  const head = editorMru[0]
  const activeGroupId = (head && groupOf(tree, head)) || (firstCenterGroupId(centerOf(tree)) ?? '')

  return { panelLayout, terminalBindings, editorMru, terminalMru, activeGroupId }
}

export function loadPersistedState(project: string): PersistedState {
  try {
    const raw = localStorage.getItem(layoutKey(project))
    if (!raw) return defaultPersistedState()
    const parsed = JSON.parse(raw) as Record<string, unknown>

    const pl = (parsed.layout ?? parsed) as Record<string, unknown>
    const layout = parseFlatLayout(pl)

    const stored = asRecord(parsed.panelLayout)
    const isNewGroupBlob = stored.version === 1 && isGroupShapeTree(stored.desktop)
    const loaded: LoadedTree = isNewGroupBlob ? loadGroupBlob(parsed, stored) : migrateOldBlob(parsed)

    // Take the flags FROM the tree. If they disagree at mount, the two mirror effects of the
    // provider fight without end ("Maximum update depth").
    const sidebars = sidebarVisibility(loaded.panelLayout.desktop)
    layout.showSidebar = sidebars.left
    layout.showRightPanel = sidebars.right

    return {
      terminalBindings: loaded.terminalBindings,
      editorMru: loaded.editorMru,
      terminalMru: loaded.terminalMru,
      activeGroupId: loaded.activeGroupId,
      mobilePane: parsed.mobilePane === 'files' || parsed.mobilePane === 'editor' || parsed.mobilePane === 'tasks' || parsed.mobilePane === 'terminal'
        ? parsed.mobilePane as PersistedState['mobilePane'] : 'files',
      layout,
      recentFiles: Array.isArray(parsed.recentFiles)
        ? (parsed.recentFiles as unknown[]).filter((s): s is string => typeof s === 'string').slice(0, 50)
        : [],
      panelLayout: loaded.panelLayout,
    }
  } catch {
    return defaultPersistedState()
  }
}

function parseDraftBucket(raw: unknown): Record<string, PersistedDraftEntry> {
  const out: Record<string, PersistedDraftEntry> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [path, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isFileTab(path)) continue
    const e = value as Record<string, unknown>
    if (!e || typeof e !== 'object') continue
    if (typeof e.draft !== 'string' && e.draft !== null) continue
    out[path] = {
      draft: e.draft as string | null,
      baseRevision: typeof e.baseRevision === 'number' ? e.baseRevision : null,
      viewportLine: typeof e.viewportLine === 'number' ? e.viewportLine : 1,
      updatedAt: typeof e.updatedAt === 'number' ? e.updatedAt : 0,
    }
  }
  return out
}

/** A legacy blob under the same key has `files` at the top; the new record has absolute paths as
 * keys. */
function isLegacyPrimaryBlob(parsed: unknown): parsed is { files: unknown } {
  return !!parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).files === 'object'
}

const legacyDraftPrefix = (project: string) => `${draftsKey(project)}:wt:`

const legacyDraftKeys = (project: string): string[] =>
  Object.keys(localStorage).filter(key => key.startsWith(legacyDraftPrefix(project)))

function mergeNewerWins(
  into: Record<string, PersistedDraftEntry> | undefined,
  add: Record<string, PersistedDraftEntry>,
): Record<string, PersistedDraftEntry> {
  if (!into) return add
  const out = { ...into }
  for (const [path, entry] of Object.entries(add)) {
    if (!out[path] || entry.updatedAt >= out[path].updatedAt) out[path] = entry
  }
  return out
}

/** The new record wins over each legacy `:wt:` key. -> See:
 * doc/main/app/data-model/persistence.md */
export function loadDraftsByWorktree(project: string, projectPath: string): PersistedDraftsByWorktree {
  const record: PersistedDraftsByWorktree = {}
  const authoritative = new Set<string>()

  const raw = localStorage.getItem(draftsKey(project))
  try {
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (isLegacyPrimaryBlob(parsed)) {
        record[projectPath] = parseDraftBucket(parsed.files)
        authoritative.add(projectPath)
      } else if (parsed && typeof parsed === 'object') {
        for (const [key, bucket] of Object.entries(parsed as Record<string, unknown>)) {
          record[key] = parseDraftBucket(bucket)
          authoritative.add(key)
        }
      }
    }
  } catch (e) {
    // The next save replaces the record, and its text is work of the user.
    const kept = `${draftsKey(project)}:damaged`
    console.warn(`[drafts] the unsaved text of ${project} is damaged and stays in localStorage as ${kept}:`, e)
    store(kept, raw!)
  }

  for (const key of legacyDraftKeys(project)) {
    const suffix = key.slice(legacyDraftPrefix(project).length)
    // The suffix is an absolute path, or in older blobs the slug.
    const abspath = suffix.startsWith('/') ? suffix : `${projectPath}/.yaco/worktrees/${suffix}`
    if (authoritative.has(abspath)) continue
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? '') as { files?: unknown }
      const files = parseDraftBucket(parsed?.files)
      if (Object.keys(files).length > 0) record[abspath] = mergeNewerWins(record[abspath], files)
    } catch { /* skip corrupt legacy blob */ }
  }

  return record
}

function pruneEmptyBuckets(record: PersistedDraftsByWorktree): PersistedDraftsByWorktree {
  const out: PersistedDraftsByWorktree = {}
  for (const [key, files] of Object.entries(record)) {
    if (Object.keys(files).length > 0) out[key] = files
  }
  return out
}

type DraftId = { key: string; path: string }
type StoredDraft = DraftId & { entry: PersistedDraftEntry }

function storageRoom(key: string, max: number): number {
  let fits = 0
  let tooLong = max
  while (tooLong - fits > Math.max(1, max / 1000)) {
    const size = Math.floor((fits + tooLong) / 2)
    try {
      localStorage.setItem(key, 'x'.repeat(size))
      fits = size
    } catch {
      tooLong = size
    }
  }
  return fits
}

/** When the storage is full, keep unsaved text before scroll positions, and the newest first. */
function saveDrafts(project: string, record: PersistedDraftsByWorktree): StoredDraft[] {
  const pruned = pruneEmptyBuckets(record)
  const all = JSON.stringify(pruned)
  if (store(draftsKey(project), all)) return []

  let room = storageRoom(draftsKey(project), all.length)
  const kept: StoredDraft[] = []
  const dropped: StoredDraft[] = []
  const entries = Object.entries(pruned)
    .flatMap(([key, files]) => Object.entries(files).map(([path, entry]) => ({ key, path, entry })))
    .sort((a, b) => Number(b.entry.draft != null) - Number(a.entry.draft != null) || b.entry.updatedAt - a.entry.updatedAt)
  for (const draft of entries) {
    const size = JSON.stringify({ [draft.key]: { [draft.path]: draft.entry } }).length
    if (size > room) { dropped.push(draft); continue }
    room -= size
    kept.push(draft)
  }
  while (!store(draftsKey(project), JSON.stringify(withChanges({}, kept))) && kept.length > 0) dropped.push(kept.pop()!)
  return dropped
}

type DraftChange = DraftId & { entry: PersistedDraftEntry | undefined }

function withChanges(record: PersistedDraftsByWorktree, changes: DraftChange[]): PersistedDraftsByWorktree {
  const out = { ...record }
  for (const { key, path, entry } of changes) {
    const { [path]: _, ...rest } = out[key] ?? {}
    out[key] = entry ? { ...rest, [path]: entry } : rest
  }
  return out
}

const without = (record: PersistedDraftsByWorktree, ids: DraftId[]) =>
  withChanges(record, ids.map(id => ({ ...id, entry: undefined })))

/** Text and scroll position count apart: a scroll here must not write the old text of this window
 * over what another one typed. */
function draftChanges(
  from: PersistedDraftsByWorktree, to: PersistedDraftsByWorktree, stored: PersistedDraftsByWorktree,
  loaded: PersistedDraftsByWorktree,
): DraftChange[] {
  return Object.keys(to).flatMap(key => Object.keys({ ...from[key], ...to[key] }).flatMap(path => {
    const old: PersistedDraftEntry | undefined = from[key]?.[path]
    const now: PersistedDraftEntry | undefined = to[key][path]
    const there: PersistedDraftEntry | undefined = stored[key]?.[path]
    const draft = now?.draft ?? null
    // Another window saved, discarded or deleted, and that took the text of this one out of the
    // storage. A text that only came from the storage may go.
    const isTypedHere = now?.updatedAt !== loaded[key]?.[path]?.updatedAt
    const lost = draft !== null && (there?.draft ?? null) === null && (isTypedHere || !!now?.isOnlyHere)
    // A new revision of the file alone goes only to the same text.
    // What another window typed later stays when the text of this one is cleared.
    const isTheirs = draft === null && (there?.draft ?? null) !== null && there?.draft !== old?.draft
    const newText = lost || (draft !== (old?.draft ?? null) && !isTheirs)
      || (draft !== null && now?.baseRevision !== old?.baseRevision && there?.draft === draft)
    const newLine = (now?.viewportLine ?? 1) !== (old?.viewportLine ?? 1)
    if (!newText && !newLine) return []
    const text = newText ? now : there
    const entry = {
      draft: text?.draft ?? null,
      baseRevision: text?.baseRevision ?? null,
      viewportLine: (newLine ? now : there)?.viewportLine ?? 1,
      updatedAt: text?.updatedAt ?? now?.updatedAt ?? 0,
    }
    return [{ key, path, entry: entry.draft !== null || entry.viewportLine > 1 ? entry : undefined }]
  }))
}

/** Remove the legacy keys, or a draft that was cleared comes back from them. Remove them FIRST:
 * both copies together can exceed the quota and evict drafts. */
export function commitDraftMigration(project: string, base: PersistedDraftsByWorktree): StoredDraft[] {
  const legacyKeys = legacyDraftKeys(project)
  if (legacyKeys.length === 0) return []
  for (const key of legacyKeys) localStorage.removeItem(key)
  return saveDrafts(project, base)
}

export function usePersistence(projectName: string, projectPath: string) {
  const [initialLayout] = useState(() => loadPersistedState(projectName))

  // Computed before any save can run: a save without the legacy drafts would lose them.
  const [initialDraftsByWorktree] = useState(() => loadDraftsByWorktree(projectName, projectPath))
  const savedDraftsRef = useRef(initialDraftsByWorktree)
  const lostTextRef = useRef<string[]>([])
  const noteSaved = useCallback((drafts: PersistedDraftsByWorktree, dropped: StoredDraft[]) => {
    // What did not fit counts as not saved, so the next flush tries it again.
    savedDraftsRef.current = without(drafts, dropped)
    const lostText = dropped.filter(({ entry }) => entry.draft !== null).map(({ path }) => path)
    if (lostText.some(path => !lostTextRef.current.includes(path))) {
      toast.error(`The browser storage is full. Save ${lostText.join(', ')}, or a reload loses the changes.`, { id: 'drafts-full' })
    }
    lostTextRef.current = lostText
  }, [])
  const savedLayoutRef = useRef<string | null>(null)

  useEffect(() => {
    const dropped = commitDraftMigration(projectName, initialDraftsByWorktree)
    if (dropped.length > 0) noteSaved(initialDraftsByWorktree, dropped)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const layoutSnapshotRef = useRef<(() => PersistedState) | null>(null)
  const draftsSnapshotRef = useRef<(() => PersistedDraftsByWorktree) | null>(null)

  // Another window can show the same project: a window without a change must not overwrite its
  // work.
  const flushLayout = useCallback(() => {
    if (!layoutSnapshotRef.current) return
    const layout = JSON.stringify(layoutSnapshotRef.current())
    if (layout === savedLayoutRef.current) return
    if (store(layoutKey(projectName), layout)) savedLayoutRef.current = layout
  }, [projectName])

  const flushDrafts = useCallback(() => {
    if (!draftsSnapshotRef.current) return
    const drafts = draftsSnapshotRef.current()
    const stored = loadDraftsByWorktree(projectName, projectPath)
    const changes = draftChanges(savedDraftsRef.current, drafts, stored, initialDraftsByWorktree)
    if (changes.length > 0) noteSaved(drafts, saveDrafts(projectName, withChanges(stored, changes)))
  }, [projectName, projectPath, noteSaved, initialDraftsByWorktree])

  const layoutTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const draftsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const scheduleLayoutSave = useCallback(() => {
    clearTimeout(layoutTimer.current)
    layoutTimer.current = setTimeout(flushLayout, 300)
  }, [flushLayout])

  const scheduleDraftsSave = useCallback(() => {
    clearTimeout(draftsTimer.current)
    draftsTimer.current = setTimeout(flushDrafts, 500)
  }, [flushDrafts])

  // A phone can end a page in the background without another event.
  useEffect(() => {
    const flush = () => {
      flushLayout()
      flushDrafts()
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [flushLayout, flushDrafts])

  useEffect(() => () => {
    flushLayout()
    flushDrafts()
    clearTimeout(layoutTimer.current)
    clearTimeout(draftsTimer.current)
  }, [flushLayout, flushDrafts])

  const bindSnapshots = useCallback((snapshots: {
    layoutRef: () => PersistedState
    draftsRef: () => PersistedDraftsByWorktree
  }) => {
    layoutSnapshotRef.current = snapshots.layoutRef
    draftsSnapshotRef.current = snapshots.draftsRef
    savedLayoutRef.current ??= localStorage.getItem(layoutKey(projectName)) ?? JSON.stringify(snapshots.layoutRef())
  }, [projectName])

  return { initialLayout, initialDraftsByWorktree, bindSnapshots, scheduleLayoutSave, scheduleDraftsSave }
}
