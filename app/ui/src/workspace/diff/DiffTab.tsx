import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { ChevronLeft, ChevronRight, ChevronsUpDown, FileText, GitBranch } from 'lucide-react'

import type { ParsedFileDiff, DiffRow, DiffSegment } from '../../lib/parseDiff'
import type { DiffHunk } from '../../lib/parseDiff'
import type { GitChange } from '../../types'
import { FileTypeIcon } from '../../components/fileExplorerIcons'
import { GIT_COLORS } from '../../components/fileGitColors'
import { ImagePreview } from '../ImagePreview'
import { parentOf } from '../compareState'
import { useBackLayer } from '../../hooks/useBackLayer'
import { LineComment, type LinePicker } from './LineComment'
import { loadDiffHighlighter, mergeSyntaxAndWord, type LineTokenizer } from '../../lib/diffHighlight'

const VIEW_MODE_KEY = 'yaco-diff-viewmode'
type ViewMode = 'unified' | 'split'

function loadViewMode(): ViewMode {
  try {
    const v = localStorage.getItem(VIEW_MODE_KEY)
    return v === 'split' ? 'split' : 'unified'
  } catch { return 'unified' }
}

function saveViewMode(mode: ViewMode) {
  try { localStorage.setItem(VIEW_MODE_KEY, mode) } catch { /* noop */ }
}

const COLORS = {
  addBg: 'color-mix(in srgb, var(--sol-green) 10%, transparent)',
  delBg: 'color-mix(in srgb, var(--sol-red) 10%, transparent)',
  addWord: 'color-mix(in srgb, var(--sol-green) 30%, transparent)',
  delWord: 'color-mix(in srgb, var(--sol-red) 30%, transparent)',
  hunkBg: 'color-mix(in srgb, var(--sol-blue) 6%, transparent)',
  gapBorder: 'var(--sol-border)',
} as const

const CONTEXT_VISIBLE = 3

function collapseContextRows(rows: DiffRow[]): Array<DiffRow | { kind: 'collapsed'; key: string; count: number; startIndex: number }> {
  const result: Array<DiffRow | { kind: 'collapsed'; key: string; count: number; startIndex: number }> = []

  let i = 0
  while (i < rows.length) {
    if (rows[i].kind !== 'context') {
      result.push(rows[i])
      i++
      continue
    }

    const runStart = i
    while (i < rows.length && rows[i].kind === 'context') i++
    const runLength = i - runStart

    if (runLength <= CONTEXT_VISIBLE * 2 + 1) {
      for (let j = runStart; j < i; j++) result.push(rows[j])
    } else {
      for (let j = runStart; j < runStart + CONTEXT_VISIBLE; j++) result.push(rows[j])
      const collapsedCount = runLength - CONTEXT_VISIBLE * 2
      result.push({ kind: 'collapsed', key: `collapse-${runStart}`, count: collapsedCount, startIndex: runStart + CONTEXT_VISIBLE })
      for (let j = i - CONTEXT_VISIBLE; j < i; j++) result.push(rows[j])
    }
  }

  return result
}

/** A selection copies nothing for a block without text, so an empty line would be lost. */
const EMPTY_LINE = '\n'

function CodeText({ text, tokenize }: { text: string; tokenize: LineTokenizer | null }) {
  if (text === '') return EMPTY_LINE
  if (!tokenize) return <>{text}</>
  return (
    <>
      {tokenize(text).map((s, i) => (
        <span key={i} className={s.cls || undefined}>{s.text}</span>
      ))}
    </>
  )
}

function Segments({ segments, highlight, tokenize }: { segments: DiffSegment[]; highlight: string; tokenize: LineTokenizer | null }) {
  const fullText = segments.map(s => s.text).join('')
  if (fullText === '') return EMPTY_LINE
  if (!tokenize) {
    return (
      <>
        {segments.map((seg, i) => (
          <span
            key={i}
            style={seg.kind !== 'same' ? { backgroundColor: highlight } : undefined}
          >
            {seg.text}
          </span>
        ))}
      </>
    )
  }

  const merged = mergeSyntaxAndWord(tokenize(fullText), segments)
  return (
    <>
      {merged.map((s, i) => (
        <span
          key={i}
          className={s.cls || undefined}
          style={s.changed ? { backgroundColor: highlight } : undefined}
        >
          {s.text}
        </span>
      ))}
    </>
  )
}

/** `isNew`: a number of the file as it is now. A click on it is for a comment on the line. */
function LineNum({ num, isNew, style }: { num: number | null; isNew?: boolean; style?: React.CSSProperties }) {
  return (
    <span
      data-pick-line={isNew && num !== null ? num : undefined}
      title={isNew && num !== null ? 'Comment on this line, or copy its reference' : undefined}
      style={{
        display: 'inline-block',
        width: 34,
        textAlign: 'right',
        paddingRight: 6,
        color: 'var(--sol-text-faint)',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        flexShrink: 0,
        fontSize: 'var(--text-ui-sm)',
        ...style,
      }}
    >
      {num ?? ''}
    </span>
  )
}

const UNIFIED_TEXT: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  paddingRight: 12,
  overflowWrap: 'anywhere',
  whiteSpace: 'pre-wrap',
}

function UnifiedRow({ row, singleCol, tokenize }: { row: DiffRow; singleCol?: 'old' | 'new'; tokenize: LineTokenizer | null }) {
  let bg = ''
  // With syntax colors the text keeps them, and only the background shows added and deleted.
  let color = tokenize ? 'var(--sol-editor-fg)' : 'var(--sol-text-dim)'
  const delColor = tokenize ? 'var(--sol-editor-fg)' : 'var(--sol-red)'
  const addColor = tokenize ? 'var(--sol-editor-fg)' : 'var(--sol-green)'

  if (row.kind === 'added') { bg = COLORS.addBg; color = addColor }
  else if (row.kind === 'deleted') { bg = COLORS.delBg; color = delColor }

  if (singleCol) {
    const num = singleCol === 'new'
      ? (row.kind === 'deleted' ? null : row.kind === 'modified' ? row.newLine : row.newLine)
      : (row.kind === 'added' ? null : row.kind === 'modified' ? row.oldLine : row.oldLine)

    if (row.kind === 'modified') {
      return (
        <>
          <div style={{ display: 'flex', backgroundColor: COLORS.delBg, color: delColor, minHeight: 20 }}>
            <LineNum num={row.oldLine} />
            <span style={UNIFIED_TEXT}>
              <Segments segments={row.oldSegments} highlight={COLORS.delWord} tokenize={tokenize} />
            </span>
          </div>
          <div style={{ display: 'flex', backgroundColor: COLORS.addBg, color: addColor, minHeight: 20 }}>
            <LineNum num={row.newLine} isNew />
            <span style={UNIFIED_TEXT}>
              <Segments segments={row.newSegments} highlight={COLORS.addWord} tokenize={tokenize} />
            </span>
          </div>
        </>
      )
    }

    return (
      <div style={{ display: 'flex', backgroundColor: bg, color, minHeight: 20 }}>
        <LineNum num={num} isNew={singleCol === 'new'} />
        <span style={UNIFIED_TEXT}><CodeText text={row.text} tokenize={tokenize} /></span>
      </div>
    )
  }

  return (
    <>
      {row.kind === 'modified' ? (
        <>
          <div style={{ display: 'flex', backgroundColor: COLORS.delBg, color: delColor, minHeight: 20 }}>
            <LineNum num={row.oldLine} />
            <LineNum num={null} />
            <span style={UNIFIED_TEXT}>
              <Segments segments={row.oldSegments} highlight={COLORS.delWord} tokenize={tokenize} />
            </span>
          </div>
          <div style={{ display: 'flex', backgroundColor: COLORS.addBg, color: addColor, minHeight: 20 }}>
            <LineNum num={null} />
            <LineNum num={row.newLine} isNew />
            <span style={UNIFIED_TEXT}>
              <Segments segments={row.newSegments} highlight={COLORS.addWord} tokenize={tokenize} />
            </span>
          </div>
        </>
      ) : (
        <div style={{ display: 'flex', backgroundColor: bg, color, minHeight: 20 }}>
          <LineNum num={row.kind === 'added' ? null : row.oldLine} />
          <LineNum num={row.kind === 'deleted' ? null : row.newLine} isNew />
          <span style={UNIFIED_TEXT}>
            {row.kind === 'context' || row.kind === 'added' || row.kind === 'deleted'
              ? <CodeText text={row.text} tokenize={tokenize} />
              : null}
          </span>
        </div>
      )}
    </>
  )
}

const SPLIT_GRID: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '34px minmax(0, 1fr) 1px 34px minmax(0, 1fr)',
  minHeight: 20,
}

const SPLIT_TEXT: React.CSSProperties = {
  paddingRight: 8,
  minWidth: 0,
  overflowWrap: 'anywhere',
  whiteSpace: 'pre-wrap',
}

function SplitRow({ row, tokenize }: { row: DiffRow; tokenize: LineTokenizer | null }) {
  const placeholderBg = 'var(--sol-base2)'
  const ctxColor = tokenize ? 'var(--sol-editor-fg)' : 'var(--sol-text-dim)'
  const delColor = tokenize ? 'var(--sol-editor-fg)' : 'var(--sol-red)'
  const addColor = tokenize ? 'var(--sol-editor-fg)' : 'var(--sol-green)'

  if (row.kind === 'context') {
    return (
      <div style={SPLIT_GRID}>
        <LineNum num={row.oldLine} />
        <span style={{ ...SPLIT_TEXT, color: ctxColor }}><CodeText text={row.text} tokenize={tokenize} /></span>
        <div style={{ backgroundColor: 'var(--sol-border)' }} />
        <LineNum num={row.newLine} isNew />
        <span style={{ ...SPLIT_TEXT, color: ctxColor }}><CodeText text={row.text} tokenize={tokenize} /></span>
      </div>
    )
  }

  if (row.kind === 'deleted') {
    return (
      <div style={SPLIT_GRID}>
        <LineNum num={row.oldLine} style={{ backgroundColor: COLORS.delBg }} />
        <span style={{ ...SPLIT_TEXT, backgroundColor: COLORS.delBg, color: delColor }}><CodeText text={row.text} tokenize={tokenize} /></span>
        <div style={{ backgroundColor: 'var(--sol-border)' }} />
        <LineNum num={null} style={{ backgroundColor: placeholderBg }} />
        <span style={{ backgroundColor: placeholderBg, minWidth: 0 }} />
      </div>
    )
  }

  if (row.kind === 'added') {
    return (
      <div style={SPLIT_GRID}>
        <LineNum num={null} style={{ backgroundColor: placeholderBg }} />
        <span style={{ backgroundColor: placeholderBg, minWidth: 0 }} />
        <div style={{ backgroundColor: 'var(--sol-border)' }} />
        <LineNum num={row.newLine} isNew style={{ backgroundColor: COLORS.addBg }} />
        <span style={{ ...SPLIT_TEXT, backgroundColor: COLORS.addBg, color: addColor }}><CodeText text={row.text} tokenize={tokenize} /></span>
      </div>
    )
  }

  return (
    <div style={SPLIT_GRID}>
      <LineNum num={row.oldLine} style={{ backgroundColor: COLORS.delBg }} />
      <span style={{ ...SPLIT_TEXT, backgroundColor: COLORS.delBg, color: delColor }}>
        <Segments segments={row.oldSegments} highlight={COLORS.delWord} tokenize={tokenize} />
      </span>
      <div style={{ backgroundColor: 'var(--sol-border)' }} />
      <LineNum num={row.newLine} isNew style={{ backgroundColor: COLORS.addBg }} />
      <span style={{ ...SPLIT_TEXT, backgroundColor: COLORS.addBg, color: addColor }}>
        <Segments segments={row.newSegments} highlight={COLORS.addWord} tokenize={tokenize} />
      </span>
    </div>
  )
}

function HunkHeader({ hunk, isActive }: { hunk: DiffHunk; isActive: boolean }) {
  return (
    <div
      className="select-none"
      style={{
        backgroundColor: COLORS.hunkBg,
        color: isActive ? 'var(--sol-blue)' : 'var(--sol-text-faint)',
        padding: '3px 12px',
        fontSize: 'var(--text-ui-sm)',
        fontFamily: 'var(--font-mono)',
        borderTop: isActive ? '2px solid var(--sol-blue)' : '1px solid var(--sol-border)',
        borderBottom: '1px solid var(--sol-border)',
        transition: 'color 120ms, border-color 120ms',
        letterSpacing: '-0.01em',
      }}
    >
      {hunk.header}
    </div>
  )
}

function InterHunkGap({ lineCount }: { lineCount: number }) {
  return (
    <div className="collapsed-context-fold" style={{ cursor: 'default' }}>
      <span>{lineCount} unchanged lines omitted</span>
    </div>
  )
}

function CollapsedContextRow({ count, onExpand }: { count: number; onExpand: () => void }) {
  return (
    <div
      className="collapsed-context-fold"
      onClick={onExpand}
    >
      <ChevronsUpDown size={10} />
      <span>{count} unchanged lines</span>
    </div>
  )
}

/** The list that the diff is in: the changes of the working tree, or those between two refs. */
export interface DiffFiles {
  refs?: { base: string; compare: string }
  files: GitChange[]
  currentPath: string
  onNavigate: (path: string) => void
}

function FileListDropdown({
  files,
  currentPath,
  onNavigate,
  onClose,
  anchorRef,
}: {
  files: GitChange[]
  currentPath: string
  onNavigate: (path: string) => void
  onClose: () => void
  anchorRef: React.RefObject<HTMLButtonElement | null>
}) {
  const dropdownRef = useRef<HTMLDivElement>(null)
  useBackLayer(true, onClose)
  const [focusedIdx, setFocusedIdx] = useState(() => files.findIndex(f => f.path === currentPath))

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node) &&
          anchorRef.current && !anchorRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [onClose, anchorRef])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
      if (e.key === 'ArrowDown') { e.preventDefault(); setFocusedIdx(i => Math.min(files.length - 1, i + 1)); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setFocusedIdx(i => Math.max(0, i - 1)); return }
      if (e.key === 'Enter') {
        e.preventDefault()
        const file = files[focusedIdx]
        if (file) { onNavigate(file.path); onClose() }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [files, focusedIdx, onNavigate, onClose])

  useEffect(() => {
    const el = dropdownRef.current?.querySelector(`[data-idx="${focusedIdx}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [focusedIdx])

  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  useEffect(() => {
    const anchor = anchorRef.current
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    setPos({ top: rect.bottom + 4, left: Math.max(8, rect.left - 80) })
  }, [anchorRef])

  if (!pos) return null

  const STATUS_BG: Record<string, string> = {
    M: 'color-mix(in srgb, var(--sol-warning) 14%, transparent)',
    U: 'color-mix(in srgb, var(--sol-diff-add) 14%, transparent)',
    A: 'color-mix(in srgb, var(--sol-diff-add) 14%, transparent)',
    D: 'color-mix(in srgb, var(--sol-diff-del) 14%, transparent)',
    C: 'color-mix(in srgb, var(--sol-status-error) 14%, transparent)',
  }

  return (
    <div
      ref={dropdownRef}
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        zIndex: 100,
        background: 'var(--sol-float-bg)',
        border: '1px solid var(--sol-border)',
        boxShadow: 'var(--elevation-2)',
        borderRadius: 'calc(8px * var(--round))',
        maxHeight: 320,
        overflowY: 'auto',
        minWidth: 220,
        maxWidth: 400,
        padding: '4px 0',
      }}
    >
      <div className="px-2 pb-1 mb-1 text-ui-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--sol-text)', borderBottom: '1px solid var(--sol-border)' }}>
        Changed files
      </div>
      {files.map((file, idx) => {
        const name = file.path.split('/').pop() || file.path
        const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : ''
        const isCurrent = file.path === currentPath
        const isFocused = idx === focusedIdx
        return (
          <div
            key={file.path}
            data-idx={idx}
            onClick={() => { onNavigate(file.path); onClose() }}
            onMouseEnter={() => setFocusedIdx(idx)}
            className="flex items-center h-[26px] px-2 text-ui-md cursor-pointer"
            style={{
              backgroundColor: isCurrent
                ? 'color-mix(in srgb, var(--sol-blue) 12%, transparent)'
                : isFocused ? 'var(--sol-hover-bg)' : undefined,
              borderLeft: isCurrent ? '2px solid var(--sol-accent)' : '2px solid transparent',
              gap: 6,
              transition: 'background-color 80ms',
            }}
          >
            <FileTypeIcon name={name} />
            <span className="truncate font-medium" style={{ color: isCurrent ? 'var(--sol-text-dark)' : 'var(--sol-text)' }}>{name}</span>
            {dir && <span className="truncate text-ui-xs min-w-0 shrink" style={{ color: 'var(--sol-text-faint)' }}>{dir}</span>}
            <span
              className="ml-auto shrink-0 rounded text-ui-2xs font-bold leading-none"
              style={{ color: GIT_COLORS[file.status], backgroundColor: STATUS_BG[file.status], padding: '2px 4px' }}
            >{file.status}</span>
          </div>
        )
      })}
    </div>
  )
}

function DiffToolbar({
  parsed,
  viewMode,
  onViewMode,
  activeIndex,
  hunkCount,
  onPrev,
  onNext,
  isMobile,
  diffFiles,
  onPrevFile,
  onNextFile,
  onOpenFile,
}: {
  parsed: ParsedFileDiff
  viewMode: ViewMode
  onViewMode: (mode: ViewMode) => void
  activeIndex: number
  hunkCount: number
  onPrev: () => void
  onNext: () => void
  isMobile: boolean
  diffFiles?: DiffFiles
  onPrevFile?: () => void
  onNextFile?: () => void
  onOpenFile?: () => void
}) {
  const navGap = isMobile ? 8 : 3
  const navReach = isMobile ? 'touch-reach after:-inset-x-1!' : 'touch-reach'
  const navBtnStyle: React.CSSProperties = {
    padding: '0 5px',
    minWidth: isMobile ? 28 : undefined,
    height: 20,
    fontSize: 'var(--text-ui-sm)',
    border: '1px solid var(--sol-border)',
    borderRadius: 'calc(3px * var(--round))',
    cursor: 'pointer',
    backgroundColor: 'transparent',
    color: 'var(--sol-text)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    transition: 'background-color 80ms',
  }

  const viewBtnBase: React.CSSProperties = {
    padding: '0 8px',
    height: 20,
    fontSize: 'var(--text-ui-xs)',
    border: '1px solid var(--sol-border)',
    cursor: 'pointer',
    color: 'var(--sol-text)',
    letterSpacing: '0.02em',
    textTransform: 'uppercase',
    transition: 'background-color 80ms, color 80ms',
  }

  const [showFileDropdown, setShowFileDropdown] = useState(false)
  const fileCountRef = useRef<HTMLButtonElement>(null)

  const currentIdx = diffFiles?.files.findIndex(f => f.path === diffFiles.currentPath) ?? -1
  const from = diffFiles?.files[currentIdx]?.from
  const fileCount = diffFiles?.files.length ?? 0

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 0,
        height: 30,
        padding: '0 10px',
        backgroundColor: 'var(--sol-header-bg)',
        borderBottom: '1px solid var(--sol-border)',
        fontSize: 'var(--text-ui-md)',
        color: 'var(--sol-text)',
        flexShrink: 0,
      }}
    >
      {diffFiles?.refs && !isMobile && (
        <>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--text-ui-sm)', color: 'var(--sol-text-dim)', marginRight: 10 }}>
            <GitBranch size={10} style={{ color: 'var(--sol-blue)' }} />
            {diffFiles.refs.base !== parentOf(diffFiles.refs.compare) && (
              <>
                <span className="font-semibold" style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-ui-xs)', color: 'var(--sol-text)' }}>{diffFiles.refs.base}</span>
                <span style={{ color: 'var(--sol-text-faint)', fontSize: 'var(--text-ui-xs)' }}>&rarr;</span>
              </>
            )}
            <span className="font-semibold" style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-ui-xs)', color: 'var(--sol-text)' }}>{diffFiles.refs.compare}</span>
          </span>
          <div className="toolbar-sep" />
        </>
      )}

      {/* Without room a count goes as a whole: a part of a number would be a wrong one. */}
      <span className="font-semibold" style={{ display: 'flex', flexWrap: 'wrap', columnGap: 6, height: 20, lineHeight: '20px', margin: isMobile ? '0 4px 0 -2px' : '0 10px 0 4px', minWidth: 0, overflow: 'hidden', fontSize: 'var(--text-ui-sm)' }}>
        <span style={{ height: 20 }} />{/* The first of a row never wraps. */}
        <span style={{ color: 'var(--sol-green)' }}>+{parsed.stats.added}</span>
        <span style={{ color: 'var(--sol-red)' }}>-{parsed.stats.deleted}</span>
      </span>

      <div className="toolbar-sep" />

      {!isMobile && (
        <>
          <span style={{ display: 'flex', margin: '0 10px' }}>
            <button
              className={viewMode === 'unified' ? 'font-bold' : 'font-medium'}
              style={{ ...viewBtnBase, borderRadius: 'calc(3px * var(--round)) 0 0 calc(3px * var(--round))', backgroundColor: viewMode === 'unified' ? 'var(--sol-bg)' : 'transparent', color: viewMode === 'unified' ? 'var(--sol-text-dark)' : 'var(--sol-text-dim)' }}
              onClick={() => onViewMode('unified')}
            >Unified</button>
            <button
              className={viewMode === 'split' ? 'font-bold' : 'font-medium'}
              style={{ ...viewBtnBase, borderRadius: '0 calc(3px * var(--round)) calc(3px * var(--round)) 0', borderLeft: 'none', backgroundColor: viewMode === 'split' ? 'var(--sol-bg)' : 'transparent', color: viewMode === 'split' ? 'var(--sol-text-dark)' : 'var(--sol-text-dim)' }}
              onClick={() => onViewMode('split')}
            >Split</button>
          </span>
          <div className="toolbar-sep" />
        </>
      )}

      <span className="truncate text-ui-sm" style={{ flex: 1, minWidth: 0, marginLeft: 10, color: 'var(--sol-text-dim)' }} title={from && `Renamed from ${from}`}>
        {from && `Renamed from ${from}`}
      </span>

      {diffFiles && fileCount > 0 && (
        <>
          <span style={{ display: 'flex', alignItems: 'center', gap: navGap, marginRight: 10 }}>
            <button className={navReach} style={navBtnStyle} onClick={onPrevFile} disabled={currentIdx <= 0} aria-label="Previous file">
              <ChevronLeft size={11} />
            </button>
            <button
              ref={fileCountRef}
              onClick={() => setShowFileDropdown(v => !v)}
              className={`${navReach} font-semibold`}
              style={{
                fontSize: 'var(--text-ui-xs)',
                color: 'var(--sol-text-dim)',
                cursor: 'pointer',
                background: showFileDropdown ? 'color-mix(in srgb, var(--sol-blue) 10%, transparent)' : 'transparent',
                border: '1px solid var(--sol-border)',
                borderRadius: 'calc(3px * var(--round))',
                padding: '1px 6px',
                height: 20,
                whiteSpace: 'nowrap',
                letterSpacing: '0.02em',
                transition: 'background-color 80ms',
              }}
            >
              {currentIdx + 1}<span className="font-normal" style={{ color: 'var(--sol-text-faint)' }}> / </span>{fileCount}
            </button>
            <button className={navReach} style={navBtnStyle} onClick={onNextFile} disabled={currentIdx >= fileCount - 1} aria-label="Next file">
              <ChevronRight size={11} />
            </button>
          </span>
          <div className="toolbar-sep" />
        </>
      )}

      <span style={{ display: 'flex', alignItems: 'center', gap: navGap, marginLeft: 10 }}>
        <button className={navReach} style={navBtnStyle} onClick={onPrev} disabled={hunkCount === 0} aria-label="Previous change">&#8593;</button>
        <button className={navReach} style={navBtnStyle} onClick={onNext} disabled={hunkCount === 0} aria-label="Next change">&#8595;</button>
        {hunkCount > 0 && (
          <span className="font-medium" style={{ fontSize: 'var(--text-ui-xs)', color: 'var(--sol-text-dim)', marginLeft: isMobile ? 0 : 4, whiteSpace: 'nowrap' }}>
            {activeIndex + 1}<span className="font-normal" style={{ color: 'var(--sol-text-faint)' }}> / </span>{hunkCount}
          </span>
        )}
        {onOpenFile && (
          <button className={navReach} style={{ ...navBtnStyle, marginLeft: isMobile ? 0 : 6 }} onClick={onOpenFile} title="Open the file here" aria-label="Open file">
            <FileText size={11} />
          </button>
        )}
      </span>

      {showFileDropdown && diffFiles && (
        <FileListDropdown
          files={diffFiles.files}
          currentPath={diffFiles.currentPath}
          onNavigate={diffFiles.onNavigate}
          onClose={() => setShowFileDropdown(false)}
          anchorRef={fileCountRef}
        />
      )}
    </div>
  )
}

function noTextDiff({ mode, status }: ParsedFileDiff, raw: string | null): string {
  const done = { added: 'added', deleted: 'deleted', modified: 'changed' }[status]
  if (mode === 'binary') return `Binary file ${done}`
  if (status !== 'modified') return `Empty file ${done}`
  return raw ? 'Only the name or the mode of the file changed' : 'No changes'
}

interface DiffPlace { raw: string | null; scrollTop: number; hunk: number; contexts: Set<string> }
/** Where the user left each diff. The pane of a phone, and a tab behind another, are not mounted. */
const places = new Map<string, DiffPlace>()
const KEPT_PLACES = 20

function setPlace(key: string, place: DiffPlace): void {
  places.delete(key)
  places.set(key, place) // The newest is the last.
  if (places.size > KEPT_PLACES) places.delete(places.keys().next().value!)
}

export function DiffTab({
  placeKey,
  raw,
  parsed,
  isMobile,
  diffFiles,
  imageUrl,
  onOpenFile,
}: {
  /** Names the diff, over all projects and worktrees. Key the component by it. */
  placeKey: string
  /** The text of the diff: the place in another text says nothing. */
  raw: string | null
  parsed: ParsedFileDiff
  isMobile: boolean
  diffFiles?: DiffFiles
  /** Of the file as it is now, when that is an image. */
  imageUrl?: string
  onOpenFile: (path: string, line?: number) => void
}) {
  const [viewMode, setViewMode] = useState<ViewMode>(loadViewMode)
  const [kept] = useState(() => {
    const place = places.get(placeKey)
    return place?.raw === raw ? place : undefined
  })
  const [activeHunkIndex, setActiveHunkIndex] = useState(kept?.hunk ?? 0)
  const [expandedContexts, setExpandedContexts] = useState<Set<string>>(kept?.contexts ?? new Set())
  const [tokenize, setTokenize] = useState<LineTokenizer | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const hunkRefs = useRef<Map<number, HTMLDivElement>>(new Map())

  useLayoutEffect(() => {
    if (kept && scrollRef.current) scrollRef.current.scrollTop = kept.scrollTop
  }, [kept])
  const keepPlace = useCallback(() => {
    if (scrollRef.current) setPlace(placeKey, { raw, scrollTop: scrollRef.current.scrollTop, hunk: activeHunkIndex, contexts: expandedContexts })
  }, [placeKey, raw, activeHunkIndex, expandedContexts])
  useEffect(keepPlace, [keepPlace])

  useEffect(() => {
    let alive = true
    loadDiffHighlighter(parsed.path).then(fn => {
      // Through an updater, or React calls the function itself as one.
      if (alive) setTokenize(() => fn)
    })
    return () => { alive = false }
  }, [parsed.path])

  const effectiveMode = isMobile ? 'unified' : viewMode

  const handleViewMode = (mode: ViewMode) => {
    setViewMode(mode)
    saveViewMode(mode)
  }

  const [prevParsed, setPrevParsed] = useState(parsed)
  if (parsed !== prevParsed) {
    setPrevParsed(parsed)
    // The agent changed the file: the user stays where they read.
    setActiveHunkIndex(i => Math.max(0, Math.min(i, parsed.hunks.length - 1)))
    setExpandedContexts(new Set())
  }

  const hunkCount = parsed.hunks.length

  const singleCol: 'old' | 'new' | undefined =
    parsed.status === 'added' ? 'new' : parsed.status === 'deleted' ? 'old' : undefined

  const scrollToHunk = useCallback((index: number) => {
    const el = hunkRefs.current.get(index)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [])

  const navigatePrev = useCallback(() => {
    setActiveHunkIndex(i => {
      const next = Math.max(0, i - 1)
      scrollToHunk(next)
      return next
    })
  }, [scrollToHunk])

  const navigateNext = useCallback(() => {
    setActiveHunkIndex(i => {
      const next = Math.max(0, Math.min(hunkCount - 1, i + 1))
      scrollToHunk(next)
      return next
    })
  }, [hunkCount, scrollToHunk])

  const currentFileIdx = diffFiles?.files.findIndex(f => f.path === diffFiles.currentPath) ?? -1

  const navigatePrevFile = useCallback(() => {
    if (!diffFiles || currentFileIdx <= 0) return
    diffFiles.onNavigate(diffFiles.files[currentFileIdx - 1].path)
  }, [diffFiles, currentFileIdx])

  const navigateNextFile = useCallback(() => {
    if (!diffFiles || currentFileIdx >= diffFiles.files.length - 1) return
    diffFiles.onNavigate(diffFiles.files[currentFileIdx + 1].path)
  }, [diffFiles, currentFileIdx])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Only with the focus in this diff or nowhere: a diff behind must not take keys from another
      // pane.
      const root = rootRef.current
      const target = e.target as HTMLElement
      if (!root || !(target === document.body || root.contains(target))) return
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return

      if (e.key === 'j') {
        e.preventDefault()
        navigateNext()
      } else if (e.key === 'k') {
        e.preventDefault()
        navigatePrev()
      } else if (e.key === '[') {
        e.preventDefault()
        navigatePrevFile()
      } else if (e.key === ']') {
        e.preventDefault()
        navigateNextFile()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [navigateNext, navigatePrev, navigatePrevFile, navigateNextFile])

  const handleExpandContext = useCallback((key: string) => {
    setExpandedContexts(prev => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
  }, [])

  const picker = useRef<LinePicker>(null)
  const pickLine = (e: React.MouseEvent) => {
    const line = Number((e.target as HTMLElement).closest<HTMLElement>('[data-pick-line]')?.dataset.pickLine)
    if (line) picker.current?.(line, e.shiftKey)
  }

  return (
    <div ref={rootRef} style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <DiffToolbar
        parsed={parsed}
        viewMode={effectiveMode}
        onViewMode={handleViewMode}
        activeIndex={activeHunkIndex}
        hunkCount={hunkCount}
        onPrev={navigatePrev}
        onNext={navigateNext}
        isMobile={isMobile}
        diffFiles={diffFiles}
        onPrevFile={navigatePrevFile}
        onNextFile={navigateNextFile}
        onOpenFile={parsed.status === 'deleted' ? undefined : () => onOpenFile(parsed.path, parsed.hunks[activeHunkIndex]?.anchorLine)}
      />
      {hunkCount === 0 ? (
        <div className="flex-1 min-h-0">
          {imageUrl && parsed.mode === 'binary' && parsed.status !== 'deleted'
            ? <ImagePreview src={`${imageUrl}&version=${/^index (\S+)/m.exec(raw ?? '')?.[1] ?? ''}`} />
            : <div className="flex items-center justify-center h-full text-ui-md" style={{ color: 'var(--sol-text)' }}>{noTextDiff(parsed, raw)}</div>}
        </div>
      ) : <div
        ref={scrollRef}
        data-testid="diff-scroller"
        onClick={pickLine}
        onScroll={keepPlace}
        style={{
          flex: 1,
          overflow: 'auto',
          fontFamily: 'var(--font-mono)',
          fontSize: 'var(--text-ui-md)',
          lineHeight: 'var(--lh-normal)',
          backgroundColor: 'var(--sol-editor-bg)',
          userSelect: 'text', // The panel tree has `select-none` for its drags.
          WebkitUserSelect: 'text',
        }}
      >
        {parsed.hunks.map((hunk, hunkIdx) => {
          const isActive = hunkIdx === activeHunkIndex

          let gapLines = 0
          if (hunkIdx > 0) {
            const prev = parsed.hunks[hunkIdx - 1]
            const prevEnd = prev.newStart + prev.newLines
            gapLines = hunk.newStart - prevEnd
          }

          const displayRows = collapseContextRows(hunk.rows)

          return (
            <div
              key={hunk.id}
              ref={el => { if (el) hunkRefs.current.set(hunkIdx, el) }}
            >
              {gapLines > 0 && <InterHunkGap lineCount={gapLines} />}
              <HunkHeader hunk={hunk} isActive={isActive} />
              {displayRows.map(item => {
                if ('count' in item && item.kind === 'collapsed') {
                  if (expandedContexts.has(item.key)) {
                    return hunk.rows
                      .slice(item.startIndex, item.startIndex + item.count)
                      .map(row => (
                        effectiveMode === 'split'
                          ? <SplitRow key={row.key} row={row} tokenize={tokenize} />
                          : <UnifiedRow key={row.key} row={row} singleCol={singleCol} tokenize={tokenize} />
                      ))
                  }
                  return (
                    <CollapsedContextRow
                      key={item.key}
                      count={item.count}
                      onExpand={() => handleExpandContext(item.key)}
                    />
                  )
                }
                const row = item as DiffRow
                return effectiveMode === 'split'
                  ? <SplitRow key={row.key} row={row} tokenize={tokenize} />
                  : <UnifiedRow key={row.key} row={row} singleCol={singleCol} tokenize={tokenize} />
              })}
            </div>
          )
        })}
      </div>}
      <LineComment ref={picker} placeKey={placeKey} parsed={parsed} compare={diffFiles?.refs?.compare} scroller={scrollRef} isMobile={isMobile} />
    </div>
  )
}
