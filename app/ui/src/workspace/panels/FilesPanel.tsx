import {
  lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState,
  useSyncExternalStore,
} from 'react'
import {
  ChevronsDownUp, FilePlus, FileSearch as FileSearchIcon, FolderPlus,
  GitBranch, Search, SearchCode, Undo2,
} from 'lucide-react'
import { KEYS, withKeys } from '../../lib/keys'
import { useFileTree } from '../../hooks/useApi'
import { FileExplorer, type FileExplorerHandle } from '../../components/FileExplorer'
import { WorktreePicker, currentWorktreeEntry } from '../../components/WorktreePicker'
import { SectionRefreshButton } from '../SectionHeader'
import { useWorkspaceNavigation } from '../useWorkspaceNavigation'
import {
  useWorkspaceEnv, useWorkspaceDataContext, useWorkspaceSelection,
  useWorkspaceLayout, useWorkspaceCommands, useWorkspaceControllers,
  useOptionalWorkspacePanelResources,
} from '../context'
import { PANEL_META } from '../panelMeta'
import type { PanelDefinition, PanelHeaderSlots } from '../panelRegistry'

const LazyWorkspaceTextSearch = lazy(() =>
  import('../WorkspaceTextSearch').then(m => ({ default: m.WorkspaceTextSearch })),
)

const TextSearchFallback = (
  <div className="flex items-center justify-center py-4">
    <div className="loading-spinner" />
  </div>
)

// PanelFrame draws the header beside the body, so the two share no React state. The panel is at
// most once in the layout, so one handle in the module is enough.
type FilesToolbar = {
  newFile: () => void
  newFolder: () => void
  collapseAll: () => void
  refresh: () => void | Promise<void>
}

const NOOP_TOOLBAR: FilesToolbar = {
  newFile: () => {},
  newFolder: () => {},
  collapseAll: () => {},
  refresh: () => {},
}

const toolbarRef: { current: FilesToolbar } = { current: NOOP_TOOLBAR }

// An unmounted panel must not leave its old closure behind.
const NOOP_DRAIN = (): void => {}

// In the module for the same reason as the toolbar above.
const worktreePickerOpen = new Map<string, boolean>()
const worktreePickerListeners = new Set<() => void>()

function setWorktreePickerOpen(project: string, open: boolean): void {
  if ((worktreePickerOpen.get(project) ?? false) === open) return
  worktreePickerOpen.set(project, open)
  worktreePickerListeners.forEach((listener) => listener())
}

function subscribeWorktreePicker(listener: () => void): () => void {
  worktreePickerListeners.add(listener)
  return () => { worktreePickerListeners.delete(listener) }
}

function useWorktreePickerOpen(project: string): boolean {
  return useSyncExternalStore(
    subscribeWorktreePicker,
    () => worktreePickerOpen.get(project) ?? false,
  )
}

// The store lives as long as the module, so it would stay open from one test to the next.
// eslint-disable-next-line react-refresh/only-export-components
export function resetWorktreePickerForTests(): void {
  worktreePickerOpen.clear()
  worktreePickerListeners.forEach((listener) => listener())
}

export function FilesPanel() {
  const env = useWorkspaceEnv()
  const data = useWorkspaceDataContext()
  const { selectedFilePath } = useWorkspaceSelection()
  const { layout } = useWorkspaceLayout()
  const commands = useWorkspaceCommands()
  const { controllers: controllersRef, revealBuffer: revealBufferRef } = useWorkspaceControllers()

  const { name: projectName, path: projectPath, worktree } = env.project
  const showTextSearch = layout.showTextSearch
  const pickerOpen = useWorktreePickerOpen(projectName)
  const changes = data.git.changes

  // On a phone the section can be below the screen.
  const { isMobile } = env.viewport
  const isSearching = showTextSearch || pickerOpen
  const rootRef = useRef<HTMLDivElement>(null)
  const wasSearchingRef = useRef(isSearching)
  useEffect(() => {
    if (isMobile && isSearching && !wasSearchingRef.current) rootRef.current?.parentElement?.parentElement?.scrollIntoView({ block: 'start' })
    wasSearchingRef.current = isSearching
  }, [isMobile, isSearching])

  const explorerRef = useRef<FileExplorerHandle>(null)
  const [contextFolder, setContextFolder] = useState('')

  // The tree of the provider survives a collapse and a hidden dock. The own hook is for tests
  // without the provider; else it is off.
  const resources = useOptionalWorkspacePanelResources()
  const ownTree = useFileTree(resources ? null : projectName, resources ? null : worktree)
  const { data: fileTree, expandDir, patchTree, refresh: refreshTree, clearLoadedDirs } =
    resources?.fileTree ?? ownTree

  const nav = useWorkspaceNavigation({ expandDir, explorerRef })

  const gitMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of changes) m.set(c.path, c.status)
    return m
  }, [changes])

  const gitFolders = useMemo(() => {
    const s = new Set<string>()
    for (const c of changes) {
      const parts = c.path.split('/')
      for (let i = 1; i < parts.length; i++) s.add(parts.slice(0, i).join('/'))
    }
    return s
  }, [changes])

  // Only while this instance owns the handle: a layout move can mount two for a moment.
  useEffect(() => {
    const toolbar: FilesToolbar = {
      newFile: () => explorerRef.current?.createFile(contextFolder || undefined),
      newFolder: () => explorerRef.current?.createFolder(contextFolder || undefined),
      collapseAll: () => { explorerRef.current?.collapseAll(); clearLoadedDirs() },
      refresh: () => refreshTree(),
    }
    toolbarRef.current = toolbar
    return () => { if (toolbarRef.current === toolbar) toolbarRef.current = NOOP_TOOLBAR }
  }, [contextFolder, clearLoadedDirs, refreshTree])

  const { handleExpandFolder } = nav
  const drainedRevealKeyRef = useRef(0)
  const drainReveal = useCallback(() => {
    const intent = revealBufferRef.current
    if (!intent || intent.key === drainedRevealKeyRef.current) return
    drainedRevealKeyRef.current = intent.key
    void handleExpandFolder(intent.path)
  }, [revealBufferRef, handleExpandFolder])

  // Also at each change of the tree, so that a reveal from before the panel could act is not lost.
  useEffect(() => {
    const ctl = controllersRef.current
    ctl.drainReveal = drainReveal
    drainReveal()
    return () => { if (ctl.drainReveal === drainReveal) ctl.drainReveal = NOOP_DRAIN }
  }, [controllersRef, drainReveal])
  useEffect(() => { drainReveal() }, [drainReveal, fileTree])

  // Not a plain setJumpRequest: a change of the focus during the reveal would send the open and the
  // jump to two editors.
  const handleOpenFileAtLine = useCallback((path: string, line: number, column: number) => {
    commands.openFileAtLine(path, line, column)
  }, [commands])

  return (
    <div ref={rootRef} data-search={isSearching || undefined} className="h-full min-h-0 flex flex-col">
      {/* A selected worktree always shows here, also in the search, because it scopes both. */}
      <WorktreePicker
        projectName={projectName}
        worktrees={env.worktrees}
        activeWorktree={env.activeWorktree}
        sessions={data.sessionsLoaded ? data.sessions.projectSessions : null}
        onSelect={env.selectWorktree}
        open={pickerOpen}
        onOpenChange={(o) => setWorktreePickerOpen(projectName, o)}
        onStart={(provider) => { void data.sessions.startSession(provider, { cwd: env.activeWorktree ?? undefined }) }}
      />
      {showTextSearch ? (
        <Suspense fallback={TextSearchFallback}>
          <LazyWorkspaceTextSearch
            projectName={projectName}
            worktree={worktree}
            onOpenFileAtLine={handleOpenFileAtLine}
          />
        </Suspense>
      ) : (
        <FileExplorer
          ref={explorerRef}
          projectName={projectName}
          projectPath={projectPath}
          worktree={worktree}
          tree={fileTree}
          gitMap={gitMap}
          gitFolders={gitFolders}
          selectedFile={selectedFilePath}
          onSelectFile={commands.openFile}
          onPreviewFile={nav.openPreviewFromExplorer}
          onOpenBeside={commands.openToSide}
          onExpandDir={expandDir}
          onFocusExplorer={() => commands.setFocusTarget('explorer')}
          onContextFolder={setContextFolder}
          onNodeFocused={commands.setExplorerFocusedPath}
          onFileRenamed={commands.retargetPaths}
          onFileDeleted={commands.deletePath}
          patchTree={patchTree}
          refreshTree={refreshTree}
        />
      )}
    </div>
  )
}

function useFilesHeader(): PanelHeaderSlots {
  const env = useWorkspaceEnv()
  const { layout } = useWorkspaceLayout()
  const commands = useWorkspaceCommands()
  const showTextSearch = layout.showTextSearch
  const projectName = env.project.name
  const pickerOpen = useWorktreePickerOpen(projectName)

  const current = currentWorktreeEntry(env.worktrees, env.activeWorktree)
  const worktreeToggle = current && (
    <button
      type="button"
      onClick={() => setWorktreePickerOpen(projectName, !pickerOpen)}
      className="section-header-icon-btn"
      title={pickerOpen ? 'Hide worktree picker' : `Select worktree (${current.branch})`}
      aria-label={pickerOpen ? 'Hide worktree picker' : 'Select worktree'}
      aria-pressed={pickerOpen}
    >
      <GitBranch />
    </button>
  )

  const actions = showTextSearch ? (
    <div className="flex gap-0.5 items-center">
      <button
        type="button"
        onClick={commands.showQuickOpen}
        className="section-header-icon-btn"
        title={withKeys('Quick file search', KEYS.quickOpen)}
        aria-label="Quick file search"
      >
        <FileSearchIcon />
      </button>
      <button
        type="button"
        className="section-header-icon-btn"
        title="Full text search"
        aria-label="Full text search"
        aria-pressed="true"
      >
        <SearchCode />
      </button>
      <button
        type="button"
        onClick={() => commands.setFilesMode('tree')}
        className="section-header-icon-btn"
        title={withKeys('Back to explorer', KEYS.textSearch)}
        aria-label="Back to explorer"
      >
        <Undo2 />
      </button>
    </div>
  ) : (
    <div className="flex gap-0.5 items-center">
      {worktreeToggle}
      <button
        type="button"
        onClick={() => commands.setFilesMode('search')}
        className="section-header-icon-btn"
        title={withKeys('Search in files', KEYS.textSearch)}
        aria-label="Search in files"
      >
        <Search />
      </button>
      <button
        type="button"
        onClick={() => toolbarRef.current.collapseAll()}
        className="section-header-icon-btn"
        title="Collapse All"
        aria-label="Collapse All"
      >
        <ChevronsDownUp />
      </button>
      <button
        type="button"
        onClick={() => toolbarRef.current.newFile()}
        className="section-header-icon-btn"
        title="New File"
        aria-label="New File"
      >
        <FilePlus />
      </button>
      <button
        type="button"
        onClick={() => toolbarRef.current.newFolder()}
        className="section-header-icon-btn"
        title="New Folder"
        aria-label="New Folder"
      >
        <FolderPlus />
      </button>
      <SectionRefreshButton onClick={() => toolbarRef.current.refresh()} title="Refresh explorer" />
    </div>
  )

  return {
    title: showTextSearch ? 'Search' : (env.project.name || 'Explorer'),
    actions,
  }
}

// eslint-disable-next-line react-refresh/only-export-components
export const filesPanelDef: PanelDefinition = {
  ...PANEL_META.files,
  Component: FilesPanel,
  useHeader: useFilesHeader,
}
