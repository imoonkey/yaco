import { useCallback, useMemo } from 'react'
import { isDiffTab, isFileTab, type FileState, type PreviewMode, type SplitDirection, type EditorTabView } from '../hooks/workspaceTypes'
import { WorkspaceBreadcrumbs } from './WorkspaceBreadcrumbs'
import { ContentsMenu } from './ContentsMenu'
import { WorkspaceEditorArea } from './WorkspaceEditorArea'
import { clampLine, readMarkdown, withComment, type FileLink, type Heading } from './markdown'
import type { FileRefs } from '../chat/useFileRefs'
import { isDelimitedFile, isHtmlFile, isMarkdownFile } from '../lib/binaryFiles'
import type { DiffState } from './useWorkspaceDiff'
import type { DiffHunk } from '../lib/parseDiff'
import type { DiffFiles } from './diff/DiffTab'
import type { JumpRequest, Quote } from './context'
import { isTaken, newRequestKey } from '../lib/takeRequest'

export interface WorkspaceEditorColumnProps {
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
  // Absolute root the file paths are relative to (the worktree, else the project).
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
  onNavigateDir: (dir: string) => Promise<void>
  onFocusEditor: () => void
  onCloseTab: () => void
  onFindFile: () => void
  onOpenDiffFile: (path: string, line?: number) => void
}

export function WorkspaceEditorColumn(props: WorkspaceEditorColumnProps) {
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
  const activeDiffTab = isDiffTab(activeTab)
  const isMd = !!activeFilePath && isMarkdownFile(activeFilePath)
  const isHtml = !!activeFilePath && isHtmlFile(activeFilePath)
  const isDelimited = !!activeFilePath && isDelimitedFile(activeFilePath)
  const activeFileState = activeFilePath ? files[activeFilePath] : null
  const activeFileContent = activeFileState?.draft ?? activeFileState?.serverContent ?? null
  // As git does it: a text has no NUL at its start. Unsaved text always shows.
  const isBinary = activeFileState?.draft == null && !!activeFileState?.serverContent?.slice(0, 8000).includes('\0')
  const activeFileError = activeFileState?.loadError ?? null
  const activeFileLoading = activeFilePath != null && activeFileContent === null && activeFileState?.status !== 'missing' && activeFileError == null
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

  const goToHeading = ({ line }: Heading) => {
    if (activeFilePath) onSetJumpRequest({ key: newRequestKey(), path: activeFilePath, line, instanceId })
  }

  // Unsaved text of the user stays unsaved, with the comment in it.
  const canComment = !!activeFilePath && !hasConflict && !activeFileState?.readOnly && activeFileState?.status !== 'missing'
  const addComment = (seen: string, line: number, comment: string): string | null => {
    if (!activeFilePath || seen !== activeFileContent) return 'The file changed just now. Save the comment again.'
    const content = withComment(seen, line, comment)
    if (content === null) return 'This code has no end yet. Save the comment again when the agent is done.'
    onUpdateDraft(activeFilePath, content)
    if (activeFileState?.draft == null) void onSaveFile(activeFilePath, content)
    return null
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden min-w-0" style={{ backgroundColor: 'var(--sol-editor-bg)' }} onMouseDown={onFocusEditor}>
      <WorkspaceBreadcrumbs activeTab={activeTab} rootPath={rootPath} onNavigateDir={onNavigateDir}
        contents={isMd && activeFileContent !== null ? <ContentsMenu content={activeFileContent} onSelect={goToHeading} /> : null} />

      <WorkspaceEditorArea
        activeTab={activeTab}
        activeFilePath={activeFilePath}
        activeFileContent={activeFileContent}
        activeFileLoading={activeFileLoading}
        activeFileError={activeFileError}
        activeViewportLine={activeViewportLine}
        isDiffTab={activeDiffTab}
        activeDiff={activeDiff}
        isMd={isMd}
        isHtml={isHtml}
        isDelimited={isDelimited}
        previewMode={previewMode}
        splitDirection={splitDirection}
        splitSize={splitSize}
        onSplitResize={(size) => onSetView({ splitSize: size })}
        hasConflict={hasConflict}
        isBinary={isBinary}
        isMissing={activeFileState?.status === 'missing'}
        readOnly={activeFileState?.readOnly}
        jumpRequest={jump}
        onComment={canComment ? addComment : undefined}
        onQuote={onQuote}
        instanceId={instanceId}
        rootPath={rootPath}
        onAcceptDisk={() => activeFilePath && onAcceptDisk(activeFilePath)}
        onForceSave={() => activeFilePath && void onForceSave(activeFilePath, activeFileContent ?? '')}
        onViewportLine={handleViewportLine}
        onActivateLine={handleActivateLine}
        fileRefs={fileRefs}
        onNavigateToFile={onNavigateToFile}
        onNavigateDir={onNavigateDir}
        onFocus={onFocusEditor}
        onCloseTab={onCloseTab}
        onDraftChange={(content) => activeFilePath && onUpdateDraft(activeFilePath, content)}
        onSave={async (content) => { if (activeFilePath) await onSaveFile(activeFilePath, content) }}
        diffHunks={editorDiffHunks}
        insertText={editorInsert?.text}
        insertRequestKey={editorInsert?.key}
        autocompleteEnabled={autocompleteEnabled}
        isMobile={isMobile}
        onFindFile={onFindFile}
        onOpenDiffFile={onOpenDiffFile}
        diffFiles={diffFiles}
        projectName={projectName}
        worktree={worktree}
      />
    </div>
  )
}
