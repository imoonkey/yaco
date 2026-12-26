import { useState, useRef, useEffect, useCallback, useMemo, lazy, Suspense, Component, type ReactNode } from 'react'
import { Editor } from '../components/Editor'
import type { DiffHunk } from '../lib/parseDiff'
import type { DiffFiles } from './diff/DiffTab'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { VResizeHandle, HResizeHandle } from './ResizeHandle'
import { KEYS } from '../lib/keys'
import { isTaken, newRequestKey } from '../lib/takeRequest'
import { isDiffTab, isFileTab, type EditorTabView, type FileState, type PreviewMode, type SplitDirection } from '../hooks/workspaceTypes'
import { isDelimitedFile, isHtmlFile, isImageFile, isMarkdownFile, isPdfFile, isVideoFile, rawFileUrl } from '../lib/binaryFiles'
import type { FileRefs } from '../chat/useFileRefs'
import type { JumpRequest, Quote } from './context'
import { clampLine, readMarkdown, withComment, type FileLink } from './markdown'
import type { DiffState } from './useWorkspaceDiff'
import { ImagePreview } from './ImagePreview'
import { PdfPreview } from './PdfPreview'
import { VideoPreview } from './VideoPreview'
import { HtmlPreview } from './HtmlPreview'
import { LazyDiffTab, LazyMarkdownPreview } from './partsAhead'

// The preview parses and lays out the WHOLE document, so in a large file even a throttled render
// blocks the typing. Only a pause renders it.
const PREVIEW_DEBOUNCE_MS = 180

const LazyDelimitedPreview = lazy(() => import('./DelimitedPreview').then((m) => ({ default: m.DelimitedPreview })))

const Loading = <div className="flex items-center justify-center h-full"><div className="loading-spinner" /></div>

// An error of a binary preview must not take the app down.
class PreviewErrorBoundary extends Component<{ children: ReactNode; fileName: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (this.state.error) {
      return (
        <div className="flex flex-col items-center justify-center h-full gap-2" style={{ color: 'var(--sol-text)' }}>
          <span className="text-ui-md">Unable to preview {this.props.fileName}</span>
          <span className="text-ui-sm" style={{ opacity: 0.7 }}>{this.state.error.message}</span>
        </div>
      )
    }
    return this.props.children
  }
}

const Notice = ({ children }: { children: ReactNode }) => (
  <div className="flex items-center justify-center h-full px-6 text-center text-ui-md" style={{ color: 'var(--sol-text)' }}>{children}</div>
)

function FileTooLarge({ canPreview }: { canPreview?: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center h-full gap-2 px-6 text-center" style={{ color: 'var(--sol-text)' }}>
      <span className="text-ui-md">&#9888; File too large to open in the editor</span>
      <span className="text-ui-sm" style={{ color: 'var(--sol-muted)' }}>
        Editing is capped at 1&nbsp;MB.{canPreview ? ' Switch to Preview to view it.' : ''}
      </span>
    </div>
  )
}

export interface WorkspaceEditorAreaProps {
  activeTab: string | null
  conflictTabs: Set<string>
  files: Record<string, FileState>
  layout: { previewMode: PreviewMode; splitDirection: SplitDirection; splitSize: number; autocompleteEnabled: boolean }
  isMobile: boolean
  activeDiff: DiffState | null
  editorDiffHunks: DiffHunk[]
  jumpRequest: JumpRequest | null
  editorInsert: { text: string; key: number } | null
  projectName: string
  worktree?: string | null
  rootPath: string
  diffFiles?: DiffFiles
  instanceId: string
  onSetView: (patch: Partial<EditorTabView>) => void
  onSaveFile: (path: string, content: string) => Promise<{ conflict: boolean }>
  onForceSave: (path: string, content: string) => Promise<void>
  onAcceptDisk: (path: string) => void
  onUpdateDraft: (path: string, content: string) => void
  onUpdateViewport: (path: string, line: number) => void
  onSetJumpRequest: (req: JumpRequest) => void
  onQuote: Quote | null
  fileRefs: FileRefs
  onNavigateToFile: (link: FileLink) => void
  onNavigateDir: (dir: string) => void
  onFocusEditor: () => void
  onCloseTab: () => void
  onFindFile: () => void
  onOpenDiffFile: (path: string, line?: number) => void
}

export function WorkspaceEditorArea(props: WorkspaceEditorAreaProps) {
  const {
    activeTab, conflictTabs,
    files, layout, isMobile,
    activeDiff, editorDiffHunks, jumpRequest, editorInsert,
    projectName, worktree, rootPath, diffFiles,
    instanceId, onSetView,
    onSaveFile, onForceSave, onAcceptDisk, onUpdateDraft, onUpdateViewport,
    onSetJumpRequest, onQuote, fileRefs, onNavigateToFile, onNavigateDir, onFocusEditor, onCloseTab, onFindFile, onOpenDiffFile,
  } = props

  const { previewMode, splitDirection, splitSize, autocompleteEnabled } = layout

  const activeFilePath = isFileTab(activeTab) ? activeTab : null
  const isMd = !!activeFilePath && isMarkdownFile(activeFilePath)
  const isHtml = !!activeFilePath && isHtmlFile(activeFilePath)
  const isDelimited = !!activeFilePath && isDelimitedFile(activeFilePath)
  const activeFileState = activeFilePath ? files[activeFilePath] : null
  const activeFileContent = activeFileState?.draft ?? activeFileState?.serverContent ?? null
  // As git does it: a text has no NUL at its start. Unsaved text always shows.
  const isBinary = activeFileState?.draft == null && !!activeFileState?.serverContent?.slice(0, 8000).includes('\0')
  const activeFileError = activeFileState?.loadError ?? null
  const isMissing = activeFileState?.status === 'missing'
  const readOnly = activeFileState?.readOnly
  const activeFileLoading = activeFilePath != null && activeFileContent === null && !isMissing && activeFileError == null
  const activeViewportLine = activeFileState?.viewportLine ?? 1
  const hasConflict = !!activeFilePath && conflictTabs.has(activeFilePath)
  const handleViewportLine = useCallback((line: number) => {
    if (activeFilePath) onUpdateViewport(activeFilePath, Math.max(1, line))
  }, [activeFilePath, onUpdateViewport])

  const handleActivateLine = useCallback((line: number) => {
    if (!activeFilePath) return
    // Only this pane takes the jump: the file can be open in two.
    onSetJumpRequest({ key: newRequestKey(), path: activeFilePath, line: clampLine(line), scroll: false, instanceId })
    if (previewMode !== 'split') onSetView({ previewMode: 'edit' })
    onFocusEditor()
  }, [activeFilePath, previewMode, instanceId, onSetJumpRequest, onSetView, onFocusEditor])

  const jump = useMemo(() => {
    if (!jumpRequest?.anchor || activeFileContent === null || isTaken(jumpRequest.key)) return jumpRequest
    return { ...jumpRequest, line: readMarkdown(activeFileContent).headings.find(({ id }) => id === jumpRequest.anchor)?.line }
  }, [jumpRequest, activeFileContent])

  // Unsaved text of the user stays unsaved, with the comment in it.
  const canComment = !!activeFilePath && !hasConflict && !readOnly && !isMissing
  const addComment = (seen: string, line: number, comment: string): string | null => {
    if (!activeFilePath || seen !== activeFileContent) return 'The file changed just now. Save the comment again.'
    const content = withComment(seen, line, comment)
    if (content === null) return 'This code has no end yet. Save the comment again when the agent is done.'
    onUpdateDraft(activeFilePath, content)
    if (activeFileState?.draft == null) void onSaveFile(activeFilePath, content)
    return null
  }

  const splitContainerRef = useRef<HTMLDivElement>(null)
  const [isDragging, setIsDragging] = useState(false)

  const previewContent = useDebouncedValue(activeFileContent ?? '', PREVIEW_DEBOUNCE_MS, activeFileContent === null ? null : activeFilePath)

  // Each side calls the scroll function of the other one directly, not through React.
  const syncRef = useRef<{
    scrollEditor: ((line: number) => void) | null
    scrollPreview: ((line: number) => void) | null
  }>({ scrollEditor: null, scrollPreview: null })

  const registerEditorSync = useCallback((fn: ((line: number) => void) | null) => {
    syncRef.current.scrollEditor = fn
  }, [])
  const registerPreviewSync = useCallback((fn: ((line: number) => void) | null) => {
    syncRef.current.scrollPreview = fn
  }, [])

  // Only for the first position after a switch of the tab or the mode.
  const [localViewportLine, setLocalViewportLine] = useState(activeViewportLine)
  const latestLineRef = useRef(activeViewportLine)
  const persistTimerRef = useRef(0)
  const onViewportLineRef = useRef(handleViewportLine)
  useEffect(() => { onViewportLineRef.current = handleViewportLine })

  // During the render: a component that mounts now needs the current line, not the debounced one.
  // So the refs rule is off for this block.
  const prevTabRef = useRef(activeTab)
  const prevPreviewModeRef = useRef(previewMode)
  /* eslint-disable react-hooks/refs */
  if (activeTab !== prevTabRef.current) {
    prevTabRef.current = activeTab
    clearTimeout(persistTimerRef.current) // It would give the line of the old file to this one.
    prevPreviewModeRef.current = previewMode
    latestLineRef.current = activeViewportLine
    setLocalViewportLine(activeViewportLine)
  } else if (previewMode !== prevPreviewModeRef.current) {
    prevPreviewModeRef.current = previewMode
    clearTimeout(persistTimerRef.current)
    setLocalViewportLine(latestLineRef.current)
  }
  /* eslint-enable react-hooks/refs */

  useEffect(() => () => clearTimeout(persistTimerRef.current), [])

  const keepLine = useCallback((line: number) => {
    latestLineRef.current = line
    clearTimeout(persistTimerRef.current)
    persistTimerRef.current = window.setTimeout(() => {
      setLocalViewportLine(line)
      onViewportLineRef.current(line)
    }, 150)
  }, [])
  const handleEditorViewportLine = useCallback((line: number) => {
    syncRef.current.scrollPreview?.(line)
    keepLine(line)
  }, [keepLine])
  const handlePreviewViewportLine = useCallback((line: number) => {
    syncRef.current.scrollEditor?.(line)
    keepLine(line)
  }, [keepLine])

  const handleSplitMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const startPos = splitDirection === 'horizontal' ? e.clientX : e.clientY
    const startSize = splitSize
    const container = splitContainerRef.current
    if (!container) return
    const containerSpan = splitDirection === 'horizontal' ? container.offsetWidth : container.offsetHeight

    const onMove = (me: MouseEvent) => {
      const currentPos = splitDirection === 'horizontal' ? me.clientX : me.clientY
      const delta = currentPos - startPos
      const pct = startSize + (delta / containerSpan) * 100
      onSetView({ splitSize: Math.max(20, Math.min(80, pct)) })
    }
    const onUp = () => {
      setIsDragging(false)
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    setIsDragging(true)
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [splitSize, splitDirection, onSetView])

  const isPreviewable = isMd || isHtml || isDelimited
  const showSplit = isPreviewable && previewMode === 'split'
  const showPreviewOnly = isPreviewable && previewMode === 'preview'
  // The buffer of a file above 1 MB never loads. HTML can still show from /raw, which has a higher
  // limit.
  const tooLarge = activeFileError?.status === 413

  const fileUrl = activeFilePath ? rawFileUrl(projectName, activeFilePath, worktree) : ''
  const binaryPreview = !activeFilePath ? null
    : isImageFile(activeFilePath) ? <ImagePreview src={fileUrl} />
    : isPdfFile(activeFilePath) ? <PdfPreview src={fileUrl} />
    : isVideoFile(activeFilePath) ? <VideoPreview src={fileUrl} />
    : null

  const previewJump = useMemo(() => (showPreviewOnly && jump?.path === activeTab && jump?.line !== undefined
    ? { key: jump.key, line: jump.line } : null), [showPreviewOnly, jump, activeTab])

  const editorElement = (
    <Editor content={activeFileContent!} filePath={activeTab!}
      viewportLine={localViewportLine}
      onViewportLine={handleEditorViewportLine}
      onRegisterSync={registerEditorSync}
      jumpToLine={jump?.path === activeTab ? jump.line : null}
      jumpRequestKey={jump?.path === activeTab ? jump.key : undefined}
      jumpScroll={jump?.path === activeTab ? jump.scroll : undefined}
      jumpKeepsFocus={jump?.keepFocus}
      onFocus={onFocusEditor}
      onCloseRequest={onCloseTab}
      onChange={(content) => activeFilePath && onUpdateDraft(activeFilePath, content)}
      onSave={async (content) => { if (activeFilePath) await onSaveFile(activeFilePath, content) }}
      readOnly={readOnly}
      diffHunks={editorDiffHunks}
      insertText={editorInsert?.text}
      insertRequestKey={editorInsert?.key}
      autocompleteEnabled={autocompleteEnabled}
      projectName={projectName}
      worktree={worktree}
    />
  )

  const editorSlot = activeFileContent !== null
    ? editorElement
    : <FileTooLarge canPreview={isHtml} />

  const previewElement = isHtml ? (
    <HtmlPreview
      content={previewContent}
      rawUrl={fileUrl}
      useRaw={tooLarge && activeFileContent === null}
    />
  ) : isDelimited ? (
    <Suspense fallback={Loading}><LazyDelimitedPreview content={previewContent} filePath={activeTab ?? ''} /></Suspense>
  ) : (
    <PreviewErrorBoundary key={activeTab} fileName={activeTab?.split('/').pop() ?? ''}><Suspense fallback={Loading}>
      <LazyMarkdownPreview
        content={previewContent}
        filePath={activeTab ?? undefined}
        projectName={projectName}
        worktree={worktree}
        rootPath={rootPath}
        viewportLine={localViewportLine}
        jump={previewJump}
        onComment={canComment ? addComment : undefined}
        onQuote={onQuote}
        paneId={instanceId}
        onViewportLine={handlePreviewViewportLine}
        onActivateLine={handleActivateLine}
        fileRefs={fileRefs}
        onNavigateToFile={onNavigateToFile}
        onNavigateDir={onNavigateDir}
        onRegisterSync={registerPreviewSync}
      />
    </Suspense></PreviewErrorBoundary>
  )

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {activeFilePath && hasConflict && (
        <div className="flex items-center gap-3 px-3 py-2 text-ui-md shrink-0" style={{ backgroundColor: 'color-mix(in srgb, var(--sol-warning) 9%, transparent)', borderBottom: '1px solid color-mix(in srgb, var(--sol-warning) 25%, transparent)', color: 'var(--sol-warning)', animation: 'panel-slide-in 200ms cubic-bezier(0.2, 0, 0, 1) both' }}>
          <span>&#9888; File changed on disk.</span>
          <button
            onClick={() => onAcceptDisk(activeFilePath)}
            className="conflict-btn px-2 py-0.5 rounded text-ui-sm cursor-pointer border"
            style={{ borderColor: 'color-mix(in srgb, var(--sol-warning) 25%, transparent)', color: 'var(--sol-warning)', transition: 'background-color 120ms' }}
          >
            Accept Disk Version
          </button>
          <button
            onClick={() => void onForceSave(activeFilePath, activeFileContent ?? '')}
            className="conflict-btn px-2 py-0.5 rounded text-ui-sm cursor-pointer border"
            style={{ borderColor: 'color-mix(in srgb, var(--sol-warning) 25%, transparent)', color: 'var(--sol-warning)', transition: 'background-color 120ms' }}
          >
            Keep Mine &amp; Save
          </button>
        </div>
      )}
      {isMissing && activeFileContent !== null && (
        <div role="status" className="px-3 py-2 text-ui-md shrink-0" style={{ borderBottom: '1px solid var(--sol-border)', color: 'var(--sol-warning)' }}>
          This file was deleted or moved on disk. Your text is only here; a save creates the file again.
        </div>
      )}
      {activeFilePath && readOnly && !isBinary && (
        <div role="status" className="px-3 py-2 text-ui-md shrink-0" style={{ borderBottom: '1px solid var(--sol-border)', color: 'var(--sol-muted)' }}>
          Read-only: this file is not UTF-8 text, so a save would change its bytes.
        </div>
      )}
      <div className="flex-1 min-h-0">
      {isDiffTab(activeTab) ? (
        !activeDiff || (activeDiff.loading && activeDiff.raw == null) ? Loading
        : activeDiff?.parsed != null ? <Suspense fallback={Loading}><LazyDiffTab key={`${projectName}:${worktree ?? ''}:${activeTab}`} placeKey={`${projectName}:${worktree ?? ''}:${activeTab}`} raw={activeDiff.raw} parsed={activeDiff.parsed} isMobile={isMobile} diffFiles={diffFiles} imageUrl={isImageFile(activeDiff.parsed.path) ? rawFileUrl(projectName, activeDiff.parsed.path, worktree) : undefined} onOpenFile={onOpenDiffFile} /></Suspense>
        : <Notice>Unable to load diff</Notice>
      ) : activeTab ? (
        binaryPreview ? (
          <PreviewErrorBoundary key={activeTab} fileName={activeTab.split('/').pop() ?? ''}>{binaryPreview}</PreviewErrorBoundary>
        ) : activeFileLoading ? Loading
        : isBinary ? <Notice>This is a binary file, so there is no text to show.</Notice>
        : activeFileContent !== null || (isHtml && tooLarge) ? (
          showSplit ? (
            <div ref={splitContainerRef} className={splitDirection === 'vertical' ? 'flex flex-col h-full' : 'flex h-full'} style={{ userSelect: isDragging ? 'none' : undefined }}>
              <div className={splitDirection === 'vertical' ? 'min-h-0 overflow-hidden' : 'min-w-0 overflow-hidden'} style={{ flex: `0 0 ${splitSize}%` }}>
                {editorSlot}
              </div>
              {splitDirection === 'vertical'
                ? <HResizeHandle onMouseDown={handleSplitMouseDown} isDragging={isDragging} />
                : <VResizeHandle onMouseDown={handleSplitMouseDown} isDragging={isDragging} />
              }
              <div className={splitDirection === 'vertical' ? 'flex-1 min-h-0 overflow-hidden' : 'flex-1 min-w-0 overflow-hidden'}>
                {previewElement}
              </div>
            </div>
          ) : showPreviewOnly ? (
            previewElement
          ) : (
            editorSlot
          )
        ) : tooLarge ? <FileTooLarge />
        : <Notice>{isMissing ? 'This file does not exist. It was deleted or moved.' : 'Unable to load file'}</Notice>
      ) : <div className="flex flex-col items-center justify-center h-full gap-2" style={{ color: 'var(--sol-text)' }}>
          <span className="text-ui-md">No file open</span>
          {isMobile
            ? <button type="button" onClick={onFindFile} className="chat-plain-button h-11 px-4 text-ui-md cursor-pointer">Find a file</button>
            : <span className="text-ui-sm">Press <kbd className="kbd">{KEYS.quickOpen}</kbd> to open a file</span>}
        </div>}
      </div>
    </div>
  )
}
