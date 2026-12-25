import { useContext, useRef, useEffect } from 'react'
import type { NodeRendererProps } from 'react-arborist'
import { GitFork } from 'lucide-react'
import { FileTypeIcon, FolderIcon } from './fileExplorerIcons'
import { GIT_COLORS, GIT_STATUS_LABELS } from './fileGitColors'
import { ExplorerContext } from './explorerContext'
import type { FileNode } from '../types'
import { isImeKey } from '../lib/typing'

const GITIGNORED_STYLE: React.CSSProperties = { opacity: 0.5 }
const INPUT_STYLE: React.CSSProperties = { color: 'var(--sol-text)', borderColor: 'var(--sol-accent)' }
const CHANGE_DOT_STYLE: React.CSSProperties = { backgroundColor: 'var(--sol-warning)' }
const COLOCATED_STYLE: React.CSSProperties = { color: 'var(--sol-violet)', width: 'var(--text-ui-sm)', height: 'var(--text-ui-sm)' }

function EditingRow({ node, style, dragHandle, data, pendingNewId, cancelCreate }: {
  node: NodeRendererProps<FileNode>['node']
  style: React.CSSProperties
  dragHandle: NodeRendererProps<FileNode>['dragHandle']
  data: FileNode
  pendingNewId: string | null
  cancelCreate: () => void
}) {
  const isNew = data.path === pendingNewId
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = inputRef.current
    if (!input || isNew) return
    const name = data.name
    const dotIndex = name.lastIndexOf('.')
    if (dotIndex > 0 && data.type === 'file') {
      input.setSelectionRange(0, dotIndex)
    } else {
      input.select()
    }
  }, [data.name, data.type, isNew])

  return (
    <div className="h-full" style={style} ref={dragHandle}>
      <div className="flex items-center gap-1 h-full mx-1 px-1">
        <span className="list-row-icon">{data.type === 'dir' ? <FolderIcon open={node.isOpen} /> : <FileTypeIcon name={data.name} />}</span>
        <input
          ref={inputRef}
          autoFocus
          className="flex-1 text-ui-md bg-transparent outline-none border-b min-w-0"
          style={INPUT_STYLE}
          defaultValue={isNew ? '' : data.name}
          onBlur={() => { node.reset(); if (isNew) cancelCreate() }}
          onKeyDown={(e) => {
            if (isImeKey(e.nativeEvent)) return
            if (e.key === 'Enter') {
              const val = e.currentTarget.value.trim()
              if (val) node.submit(val)
              else { node.reset(); if (isNew) cancelCreate() }
            }
            if (e.key === 'Escape') { node.reset(); if (isNew) cancelCreate() }
          }}
        />
      </div>
    </div>
  )
}

export function FileNodeRenderer({ node, style, dragHandle }: NodeRendererProps<FileNode>) {
  const { gitMap, gitFolders, bindContextMenu, reportContextFolder, onPreviewFile, onPinFile, onExpandDir, pendingNewId, cancelCreate } = useContext(ExplorerContext)
  const d = node.data
  const gitStatus = gitMap.get(d.path)
  const folderChanged = d.type === 'dir' && gitFolders.has(d.path)
  const isSelected = node.isSelected
  const isGitignored = d.gitignored === true
  const nameColor = isGitignored ? 'var(--sol-text-faint)'
    : gitStatus ? (GIT_COLORS[gitStatus] || 'var(--sol-text)')
    : folderChanged ? 'var(--sol-warning)'
    : isSelected ? 'var(--sol-blue)'
    : 'var(--sol-text)'

  if (node.isEditing) {
    return <EditingRow node={node} style={style} dragHandle={dragHandle} data={d} pendingNewId={pendingNewId} cancelCreate={cancelCreate} />
  }

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation()
    // This replaces the row click of react-arborist, so a modifier click must select here.
    if (e.metaKey || e.ctrlKey) {
      if (node.isSelected) node.deselect()
      else node.selectMulti()
      return
    }
    if (e.shiftKey) {
      node.selectContiguous()
      return
    }
    reportContextFolder(d.path, d.type)
    if (d.type === 'dir') {
      node.select()
      node.focus()
      if (!node.isOpen) onExpandDir?.(d.path)
      node.toggle()
      return
    }
    if (onPreviewFile) {
      onPreviewFile(d.path)
    } else {
      node.handleClick(e)
    }
  }

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (d.type === 'file' && onPinFile) {
      onPinFile(d.path)
    }
  }

  return (
    <div className="h-full" style={style} ref={dragHandle}>
      <div
        className="list-row flex items-center gap-1 h-full mx-1 px-1 text-ui-md"
        data-selected={isSelected || undefined}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        {...bindContextMenu(d.path, d.type)}
      >
        <span className="list-row-icon" style={isGitignored ? GITIGNORED_STYLE : undefined}>
          {d.type === 'dir' ? <FolderIcon open={node.isOpen} /> : <FileTypeIcon name={d.name} />}
        </span>
        <span className="flex-1 truncate" style={{ color: nameColor }}>{d.name}</span>
        {d.colocated && <span className="shrink-0" title="Sub-repo (colocated git repository)"><GitFork style={COLOCATED_STYLE} aria-label="Sub-repo" /></span>}
        {!isGitignored && gitStatus && <span className="text-ui-xs font-semibold shrink-0" style={{ color: GIT_COLORS[gitStatus] }} title={GIT_STATUS_LABELS[gitStatus]}>{gitStatus}</span>}
        {!isGitignored && folderChanged && !gitStatus && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={CHANGE_DOT_STYLE} title="Contains changes" />}
      </div>
    </div>
  )
}
