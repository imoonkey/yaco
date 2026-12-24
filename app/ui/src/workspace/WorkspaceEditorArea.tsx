import { useState, useRef, useEffect, useCallback, lazy, Suspense, Component, type ReactNode } from 'react'
import { Editor } from '../components/Editor'
import type { DiffHunk } from '../lib/parseDiff'
import type { ParsedFileDiff } from '../lib/parseDiff'
import type { CompareContext } from './diff/DiffTab'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { VResizeHandle, HResizeHandle } from './ResizeHandle'

// The preview is a derived view rendered by re-parsing + re-laying-out the WHOLE
// document, so on a large file even a throttled (mid-typing) render blocks input.
// Debounce it instead: the preview updates only when typing pauses, so there is zero
// preview work during a burst. The live `draft` still feeds the CodeMirror editor and
// every correctness path unchanged. (Tuned so it feels immediate on a pause.)
const PREVIEW_DEBOUNCE_MS = 180
import type { PreviewMode, SplitDirection } from '../hooks/workspaceTypes'
import { isImageFile, isPdfFile, isVideoFile, rawFileUrl } from '../lib/binaryFiles'
import { ImagePreview } from './ImagePreview'
import { PdfPreview } from './PdfPreview'
import { VideoPreview } from './VideoPreview'
import { HtmlPreview } from './HtmlPreview'

const LazyDiffTab = lazy(() => import('./diff/DiffTab').then((m) => ({ default: m.DiffTab })))
const LazyMarkdownPreview = lazy(() => import('./MarkdownPreview').then((m) => ({ default: m.MarkdownPreview })))
const LazyDelimitedPreview = lazy(() => import('./DelimitedPreview').then((m) => ({ default: m.DelimitedPreview })))

const Loading = <div className="flex items-center justify-center h-full"><div className="loading-spinner" /></div>

// --- Error boundary for binary previews (isolates react-pdf/image errors from the app) ---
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

// --- Too-large notice (shown when a file exceeds the editor's 1 MB content cap) ---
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

// --- Editor Area (conflict banner + content switching) ---
export function WorkspaceEditorArea({
  activeTab,
  activeFilePath,
  activeFileContent,
  activeFileLoading,
  activeFileError,
  activeViewportLine,
  isDiffTab,
  activeDiff,
  isMd,
  isHtml,
  isDelimited,
  previewMode,
  splitDirection,
  splitSize,
  onSplitResize,
  hasConflict,
  readOnly,
  jumpRequest,
  onAcceptDisk,
  onForceSave,
  onViewportLine,
  onActivateLine,
  onNavigateToFile,
  onNavigateDir,
  onFocus,
  onCloseTab,
  onDraftChange,
  onSave,
  diffHunks,
  insertText,
  insertRequestKey,
  autocompleteEnabled,
  isMobile,
  compareContext,
  projectName,
  worktree,
}: {
  activeTab: string | null
  activeFilePath: string | null
  activeFileContent: string | null
  activeFileLoading: boolean
  activeFileError?: { status: number; message: string } | null
  activeViewportLine: number
  isDiffTab: boolean | undefined
  activeDiff: { raw: string | null; parsed: ParsedFileDiff | null; loading: boolean } | null
  isMd: boolean | undefined
  isHtml: boolean | undefined
  isDelimited: boolean | undefined
  previewMode: PreviewMode
  splitDirection: SplitDirection
  splitSize: number
  onSplitResize: (size: number) => void
  hasConflict: boolean
  readOnly?: boolean
  jumpRequest: { key: number; path: string; line: number; scroll?: boolean } | null
  onAcceptDisk: () => void
  onForceSave: () => void
  onViewportLine: (line: number) => void
  onActivateLine: (line: number) => void
  onNavigateToFile?: (path: string) => void
  onNavigateDir?: (path: string) => void
  onFocus: () => void
  onCloseTab: () => void
  onDraftChange: (content: string) => void
  onSave: (content: string) => Promise<void>
  diffHunks?: DiffHunk[]
  insertText?: string | null
  insertRequestKey?: number
  autocompleteEnabled?: boolean
  isMobile?: boolean
  compareContext?: CompareContext
  projectName: string
  worktree?: string | null
}) {
  const splitContainerRef = useRef<HTMLDivElement>(null)
  const [isDragging, setIsDragging] = useState(false)

  // Debounced mirror of the live buffer, fed to the preview only. The CM editor keeps
  // the live `activeFileContent`; the preview re-renders only after typing pauses
  // (~180ms), so a large document is never re-parsed/re-laid-out mid-keystroke. Keyed
  // on the file path so a tab switch adopts the new file's content immediately.
  const previewContent = useDebouncedValue(activeFileContent ?? '', PREVIEW_DEBOUNCE_MS, activeFilePath)

  // --- Scroll sync channel ---
  // Editor and Preview register LERP scroll functions here; each side calls
  // the other's function directly from its scroll handler — bypasses React.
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

  // Viewport line state — only for initial positioning on tab/mode switch.
  // Real-time sync goes through the imperative channel above.
  const [localViewportLine, setLocalViewportLine] = useState(activeViewportLine)
  const latestLineRef = useRef(activeViewportLine)
  const persistTimerRef = useRef(0)
  const onViewportLineRef = useRef(onViewportLine)
  useEffect(() => { onViewportLineRef.current = onViewportLine })

  // Flush latest viewport line on tab or mode change so newly mounted
  // components get the current position, not a debounce-stale value.
  // This is React's "adjust state during render on prop change" pattern; it reads
  // mutable refs (latestLineRef updated on every scroll, persistTimerRef) during
  // render to seed the child position without a wasted extra render — so the
  // refs rule is scoped off for just this guarded block.
  const prevTabRef = useRef(activeTab)
  const prevPreviewModeRef = useRef(previewMode)
  /* eslint-disable react-hooks/refs */
  if (activeTab !== prevTabRef.current) {
    prevTabRef.current = activeTab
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

  // Editor scroll → sync Preview imperatively, debounce persist
  const handleEditorViewportLine = useCallback((line: number) => {
    syncRef.current.scrollPreview?.(line)
    latestLineRef.current = line
    clearTimeout(persistTimerRef.current)
    persistTimerRef.current = window.setTimeout(() => {
      setLocalViewportLine(line)
      onViewportLineRef.current(line)
    }, 150)
  }, [])

  // Preview scroll → sync Editor imperatively, debounce persist
  const handlePreviewViewportLine = useCallback((line: number) => {
    syncRef.current.scrollEditor?.(line)
    latestLineRef.current = line
    clearTimeout(persistTimerRef.current)
    persistTimerRef.current = window.setTimeout(() => {
      setLocalViewportLine(line)
      onViewportLineRef.current(line)
    }, 150)
  }, [])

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
      onSplitResize(Math.max(20, Math.min(80, pct)))
    }
    const onUp = () => {
      setIsDragging(false)
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    setIsDragging(true)
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [splitSize, splitDirection, onSplitResize])

  const isPreviewable = isMd || isHtml || isDelimited
  const showSplit = isPreviewable && previewMode === 'split'
  const showPreviewOnly = isPreviewable && previewMode === 'preview'
  // Over the editor's 1 MB content cap: the buffer never loaded. HTML can still
  // preview from the higher-limit /raw endpoint; the editor pane shows a notice.
  const tooLarge = activeFileError?.status === 413

  const editorElement = (
    <Editor content={activeFileContent!} filePath={activeTab!}
      viewportLine={localViewportLine}
      onViewportLine={handleEditorViewportLine}
      onRegisterSync={registerEditorSync}
      jumpToLine={jumpRequest?.path === activeTab ? jumpRequest.line : null}
      jumpRequestKey={jumpRequest?.path === activeTab ? jumpRequest.key : undefined}
      jumpScroll={jumpRequest?.path === activeTab ? jumpRequest.scroll : undefined}
      onFocus={onFocus}
      onCloseRequest={onCloseTab}
      onChange={onDraftChange}
      onSave={onSave}
      readOnly={readOnly}
      diffHunks={diffHunks}
      insertText={insertText}
      insertRequestKey={insertRequestKey}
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
      rawUrl={activeTab ? rawFileUrl(projectName, activeTab, worktree) : ''}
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
        viewportLine={localViewportLine}
        onViewportLine={handlePreviewViewportLine}
        onActivateLine={onActivateLine}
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
            onClick={onAcceptDisk}
            className="conflict-btn px-2 py-0.5 rounded text-ui-sm cursor-pointer border"
            style={{ borderColor: 'color-mix(in srgb, var(--sol-warning) 25%, transparent)', color: 'var(--sol-warning)', transition: 'background-color 120ms' }}
          >
            Accept Disk Version
          </button>
          <button
            onClick={onForceSave}
            className="conflict-btn px-2 py-0.5 rounded text-ui-sm cursor-pointer border"
            style={{ borderColor: 'color-mix(in srgb, var(--sol-warning) 25%, transparent)', color: 'var(--sol-warning)', transition: 'background-color 120ms' }}
          >
            Keep Mine &amp; Save
          </button>
        </div>
      )}
      {activeFilePath && readOnly && (
        <div role="status" className="px-3 py-2 text-ui-md shrink-0" style={{ borderBottom: '1px solid var(--sol-border)', color: 'var(--sol-muted)' }}>
          Read-only: this file is not UTF-8 text, so a save would change its bytes.
        </div>
      )}
      <div className="flex-1 min-h-0">
      {isDiffTab ? (
        !activeDiff || (activeDiff.loading && activeDiff.raw == null) ? Loading
        : activeDiff?.parsed != null ? <Suspense fallback={Loading}><LazyDiffTab key={`${projectName}:${worktree ?? ''}:${activeTab}`} placeKey={`${projectName}:${worktree ?? ''}:${activeTab}`} raw={activeDiff.raw} parsed={activeDiff.parsed} isMobile={!!isMobile} compareContext={compareContext} /></Suspense>
        : <div className="flex items-center justify-center h-full" style={{ color: 'var(--sol-text)' }}>Unable to load diff</div>
      ) : activeTab ? (
        activeFilePath && isImageFile(activeFilePath) ? (
          <PreviewErrorBoundary key={activeFilePath} fileName={activeFilePath.split('/').pop() ?? ''}>
            <ImagePreview src={rawFileUrl(projectName, activeFilePath, worktree)} />
          </PreviewErrorBoundary>
        ) : activeFilePath && isPdfFile(activeFilePath) ? (
          <PreviewErrorBoundary key={activeFilePath} fileName={activeFilePath.split('/').pop() ?? ''}>
            <PdfPreview src={rawFileUrl(projectName, activeFilePath, worktree)} />
          </PreviewErrorBoundary>
        ) : activeFilePath && isVideoFile(activeFilePath) ? (
          <PreviewErrorBoundary key={activeFilePath} fileName={activeFilePath.split('/').pop() ?? ''}>
            <VideoPreview src={rawFileUrl(projectName, activeFilePath, worktree)} />
          </PreviewErrorBoundary>
        ) : activeFileLoading ? Loading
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
        : <div className="flex items-center justify-center h-full" style={{ color: 'var(--sol-text)' }}>Unable to load file</div>
      ) : <div className="flex flex-col items-center justify-center h-full gap-2" style={{ color: 'var(--sol-text)' }}>
          <span className="text-ui-md">No file open</span>
          <span className="text-ui-sm">
            Press <kbd className="inline-block px-1.5 py-0.5 rounded text-ui-xs font-mono" style={{ backgroundColor: 'color-mix(in srgb, var(--sol-muted) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--sol-muted) 20%, transparent)' }}>{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'}+P</kbd> to open a file
          </span>
        </div>}
      </div>
    </div>
  )
}
