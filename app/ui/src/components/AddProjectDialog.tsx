import { useState, useEffect, useRef, useCallback } from 'react'
import { X, GitBranch } from 'lucide-react'
import { browseDirs, addProject } from '../hooks/useApi'
import { DialogShell } from './DialogShell'
import { errorText } from '../lib/apiError'
import { store } from '../lib/storage'
import type { BrowseEntry } from '../hooks/useApi'
import { isImeKey } from '../lib/typing'

const STORAGE_KEY = 'yaco-last-browse-dir'
const DEFAULT_PREFIX = '~/'

function getInitialPath(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || DEFAULT_PREFIX
  } catch {
    return DEFAULT_PREFIX
  }
}

function saveLastDir(path: string) {
  const lastSlash = path.lastIndexOf('/')
  if (lastSlash > 0) {
    store(STORAGE_KEY, path.slice(0, lastSlash + 1))
  }
}

/** Letters that are not ASCII stay, and the server says what is wrong: without them, two folders
 * can get one name. */
function projectName(folder: string): string {
  return folder.replace(/[^\w.\-\u0080-\uffff]+/g, '-')
}

export function AddProjectDialog({
  onAdded,
  onClose,
}: {
  onAdded: (name: string) => void
  onClose: () => void
}) {
  const [path, setPath] = useState(getInitialPath)
  const [ownName, setOwnName] = useState('')
  const [allEntries, setAllEntries] = useState<BrowseEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [highlighted, setHighlighted] = useState(-1)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const fetchId = useRef(0)

  const lastSlash = path.lastIndexOf('/')
  const suffix = lastSlash >= 0 && lastSlash < path.length - 1
    ? path.slice(lastSlash + 1).toLowerCase()
    : ''
  const entries = suffix
    ? allEntries.filter(e => e.name.toLowerCase().startsWith(suffix))
    : allEntries

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const fetchEntries = useCallback(async (prefix: string) => {
    const id = ++fetchId.current
    setLoading(true)
    setError(null)
    try {
      const result = await browseDirs(prefix)
      if (id !== fetchId.current) return
      setAllEntries(result)
      setHighlighted(-1)
    } catch {
      if (id !== fetchId.current) return
      setAllEntries([])
    } finally {
      if (id === fetchId.current) setLoading(false)
    }
  }, [])

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (path.endsWith('/') && path.length > 1) {
      setAllEntries([])
      fetchEntries(path)
    }
    setHighlighted(-1)
  }, [path, fetchEntries])
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (highlighted < 0 || !listRef.current) return
    const el = listRef.current.children[highlighted] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [highlighted])

  const selectEntry = (entry: BrowseEntry) => {
    const next = entry.path + '/'
    setPath(next)
    setOwnName('')
    inputRef.current?.focus()
  }

  const trimmed = path.replace(/\/+$/, '')
  const folderName = projectName(trimmed.split('/').pop()!)
  const needsName = /[^\w.-]/.test(folderName)

  const handleSubmit = async () => {
    if (!trimmed) return
    const name = ownName.trim() || folderName

    setSubmitting(true)
    setError(null)
    try {
      await addProject(name, trimmed)
      saveLastDir(path)
      onAdded(name)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isImeKey(e.nativeEvent)) return
    if (entries.length === 0) {
      if (e.key === 'Enter') {
        e.preventDefault()
        handleSubmit()
      }
      return
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlighted(h => Math.min(h + 1, entries.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlighted(h => Math.max(h - 1, -1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (highlighted >= 0 && highlighted < entries.length) {
        selectEntry(entries[highlighted])
      } else {
        handleSubmit()
      }
    }
  }

  return (
    <DialogShell onClose={onClose} className="rounded-xl w-full mx-4" style={{ maxWidth: 480 }}>
      <div
        className="flex items-center justify-between px-4 h-10"
        style={{ borderBottom: '1px solid var(--sol-tab-bg)' }}
      >
        <span className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>
          Add Project
        </span>
        <button
          onClick={onClose}
          className="w-6 h-6 flex items-center justify-center rounded text-ui-2xl cursor-pointer"
          style={{ color: 'var(--sol-text)' }}
          aria-label="Close"
        >
          <X size={14} />
        </button>
      </div>

      <div className="px-4 py-3">
        <label className="block text-ui-sm font-medium mb-1" style={{ color: 'var(--sol-text)' }}>
          Path
        </label>
        <input
          ref={inputRef}
          type="text"
          value={path}
          onChange={(e) => { setPath(e.target.value); setOwnName(''); setError(null) }}
          onKeyDown={handleKeyDown}
          className="w-full h-9 px-2 rounded-md text-ui-md outline-none"
          style={{
            backgroundColor: 'var(--sol-bg)',
            border: '1px solid var(--sol-tab-bg)',
            color: 'var(--sol-text-dark)',
            transition: 'border-color 120ms, box-shadow 120ms',
          }}
          onFocus={(e) => { e.target.style.borderColor = 'var(--sol-focus-border)'; e.target.style.boxShadow = '0 0 0 2px color-mix(in srgb, var(--sol-focus-border) 25%, transparent)' }}
          onBlur={(e) => { e.target.style.borderColor = 'var(--sol-tab-bg)'; e.target.style.boxShadow = 'none' }}
          spellCheck={false}
          autoComplete="off"
        />

        {entries.length > 0 && (
          <div
            ref={listRef}
            className="mt-1 rounded-md overflow-y-auto"
            style={{
              maxHeight: 200,
              backgroundColor: 'var(--sol-bg)',
              border: '1px solid var(--sol-tab-bg)',
              boxShadow: 'var(--elevation-2)',
              animation: 'menu-enter 200ms cubic-bezier(0.2, 0, 0, 1) both',
            }}
          >
            {entries.map((entry, i) => (
              <div
                key={entry.path}
                className="flex items-center gap-2 px-2 h-8 cursor-pointer text-ui-md"
                style={{
                  backgroundColor: i === highlighted ? 'var(--sol-search-match-bg)' : undefined,
                  color: 'var(--sol-text-dark)',
                  transition: 'background-color 120ms',
                }}
                onMouseEnter={() => setHighlighted(i)}
                onClick={() => selectEntry(entry)}
              >
                <span
                  className="flex items-center justify-center"
                  style={{ color: entry.isGit ? 'var(--sol-green)' : 'transparent' }}
                >
                  <GitBranch size={10} />
                </span>
                <span className="flex-1 truncate">{entry.name}</span>
                {entry.isGit && (
                  <span className="text-ui-xs shrink-0" style={{ color: 'var(--sol-text-faint)' }}>
                    git
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        {!loading && entries.length === 0 && path.endsWith('/') && path.length > 1 && (
          <div className="mt-1 text-ui-sm px-1" style={{ color: 'var(--sol-text)' }}>
            No subdirectories
          </div>
        )}
        {!loading && entries.length === 0 && suffix && allEntries.length > 0 && (
          <div className="mt-1 text-ui-sm px-1" style={{ color: 'var(--sol-text)' }}>
            No matches
          </div>
        )}

        {loading && (
          <div className="mt-1 text-ui-sm px-1" style={{ color: 'var(--sol-text)' }}>
            Loading…
          </div>
        )}

        {needsName && (
          <label className="mt-3 block text-ui-sm font-medium" style={{ color: 'var(--sol-text)' }}>
            Name
            <input
              type="text"
              value={ownName}
              onChange={(e) => { setOwnName(e.target.value); setError(null) }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !isImeKey(e.nativeEvent)) handleSubmit() }}
              placeholder={'Letters, digits, ".", "_" and "-"'}
              className="mt-1 w-full h-9 px-2 rounded-md text-ui-md font-normal outline-none"
              style={{ backgroundColor: 'var(--sol-bg)', border: '1px solid var(--sol-tab-bg)', color: 'var(--sol-text-dark)' }}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
        )}

        {error && (
          <div className="mt-2 text-ui-sm px-1" style={{ color: 'var(--sol-red)' }}>
            {error}
          </div>
        )}
      </div>

      <div
        className="flex items-center justify-end gap-2 px-4 h-11"
        style={{ borderTop: '1px solid var(--sol-tab-bg)' }}
      >
        <button
          onClick={onClose}
          className="px-3 h-7 rounded-md text-ui-md font-medium cursor-pointer transition-colors text-[var(--sol-base01)] hover:text-[var(--sol-text-dark)] hover:bg-[var(--sol-hover-bg)]"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting || !path.replace(/\/+$/, '')}
          className="px-3 h-7 rounded-md text-ui-md font-medium cursor-pointer transition-colors"
          style={{
            backgroundColor: 'var(--sol-accent)',
            color: 'var(--sol-base3)',
            opacity: submitting || !path.replace(/\/+$/, '') ? 0.5 : 1,
          }}
        >
          {submitting ? 'Adding…' : 'Add'}
        </button>
      </div>
    </DialogShell>
  )
}
