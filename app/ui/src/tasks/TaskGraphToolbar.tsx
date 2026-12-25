import { useState, useRef, useEffect } from 'react'
import { ChevronsRight, ChevronsDown } from 'lucide-react'
import type { TaskState } from './taskGraphModel'
import type { TaskWorkspaceLayout, Workset } from './useTaskGraphInteraction'
import { KEYS, withKeys } from '../lib/keys'
import { useIsMobile, useIsWideViewport } from '../hooks/useIsMobile'
import { useBackLayer } from '../hooks/useBackLayer'
import { STATE_COLORS } from './taskGraphConstants'
import { StateDot } from './shared/StateDot'
import { isTaskScreenKey } from './taskKeys'
import { isImeKey } from '../lib/typing'

const ALL_STATES: TaskState[] = ['ready', 'running', 'done', 'blocked', 'cancelled']
const PHONE_COUNTS: TaskState[] = ['running', 'blocked']
const ALL_WORKSETS: Workset[] = ['active', 'backlog', 'archive']

function ToggleChip({ on, label, dot, count, onClick, children }: {
  on: boolean
  label?: string
  dot?: string
  count?: number
  onClick: () => void
  children: string
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1 px-2 py-0.5 pointer-coarse:py-1.5 rounded text-ui-sm font-medium cursor-pointer transition-colors ${on ? '' : 'hover:bg-sol-hover-bg'}`}
      aria-label={label}
      aria-pressed={on}
      style={{ backgroundColor: on ? `color-mix(in srgb, ${dot ?? 'var(--sol-blue)'} 15%, transparent)` : undefined, color: on ? dot ?? 'var(--sol-blue)' : 'var(--sol-text)' }}
    >
      {dot && <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: on ? dot : undefined, boxShadow: on ? undefined : `inset 0 0 0 1px ${dot}` }} />}
      {children}
      {!!count && <span className="tabular-nums">{count}</span>}
    </button>
  )
}

export function TaskGraphToolbar({ layout, stateCounts, stateFilters, worksets, searchQuery, searchMatchCount, allCollapsed, allExpanded, onSetLayout, onToggleState, onToggleWorkset, onSearchChange, onSearchSubmit, onCollapseAll, onExpandAll }: {
  layout: TaskWorkspaceLayout
  stateCounts: Record<TaskState, number>
  stateFilters: Set<TaskState>
  worksets: Set<Workset>
  searchQuery: string
  searchMatchCount: number
  allCollapsed: boolean
  allExpanded: boolean
  onSetLayout: (layout: TaskWorkspaceLayout) => void
  onToggleState: (state: TaskState) => void
  onToggleWorkset: (workset: Workset) => void
  onSearchChange: (query: string) => void
  onSearchSubmit: () => void
  onCollapseAll: () => void
  onExpandAll: () => void
}) {
  const isMobile = useIsMobile()
  const ganttCapable = useIsWideViewport()
  const isNow = layout === 'now'
  // Now has its own groups, so the filters and the folds say nothing there.
  const showsDesktopFilters = !isMobile && !isNow
  const [filtersOpen, setFiltersOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const filtersRef = useRef<HTMLDivElement>(null)
  useBackLayer(filtersOpen, () => setFiltersOpen(false))

  useEffect(() => {
    if (!filtersOpen) return
    const close = (e: PointerEvent) => { if (!filtersRef.current?.contains(e.target as Node)) setFiltersOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [filtersOpen])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === '/' && isTaskScreenKey(e)) {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [])

  const layoutControl = (
    <div className="shrink-0 flex items-center gap-0.5" role="group" aria-label="Layout mode">
      <ToggleChip on={isNow} onClick={() => onSetLayout('now')}>Now</ToggleChip>
      <ToggleChip on={layout === 'stacked' || (layout === 'gantt' && !ganttCapable)} onClick={() => onSetLayout('stacked')}>Stacked</ToggleChip>
      {ganttCapable && <ToggleChip on={layout === 'gantt'} onClick={() => onSetLayout('gantt')}>Gantt</ToggleChip>}
    </div>
  )

  const worksetChips = (
    <div className="shrink-0 flex items-center gap-0.5 pointer-coarse:gap-1" role="group" aria-label="Workset filter">
      {ALL_WORKSETS.map(ws => (
        <ToggleChip key={ws} on={worksets.has(ws)} label={`Workset: ${ws}`} onClick={() => onToggleWorkset(ws)}>{ws}</ToggleChip>
      ))}
    </div>
  )

  const filterChips = (
    <div className={`flex items-center gap-0.5 pointer-coarse:gap-1 ${isMobile ? 'flex-wrap' : 'shrink-0'}`} role="group" aria-label="State filter">
      {ALL_STATES.map(state => (
        <ToggleChip key={state} on={stateFilters.has(state)} label={`Filter: ${state}`} dot={STATE_COLORS[state]} count={stateCounts[state]} onClick={() => onToggleState(state)}>{state}</ToggleChip>
      ))}
    </div>
  )

  return (
    <div
      className="shrink-0 flex items-center gap-2 px-2"
      style={{ height: isMobile ? 40 : 36, backgroundColor: 'var(--sol-header-bg)', borderBottom: '1px solid var(--sol-border)' }}
    >
      <div className={`flex items-center gap-2 min-w-0 ${isMobile ? '' : 'py-1 overflow-x-auto [scrollbar-width:none]'}`}>
        {layoutControl}

        {showsDesktopFilters && <div className="shrink-0" style={{ width: 1, height: 16, backgroundColor: 'var(--sol-border)' }} />}

        {showsDesktopFilters && (
          <div className="shrink-0 flex items-center gap-0.5">
            {!allCollapsed && (
              <button
                onClick={onCollapseAll}
                className="w-6 h-6 rounded flex items-center justify-center cursor-pointer transition-colors hover:bg-sol-hover-bg"
                style={{ color: 'var(--sol-text)' }}
                aria-label="Collapse all groups"
                title={withKeys('Collapse all groups', KEYS.collapseAllTasks)}
              >
                <ChevronsRight size={13} />
              </button>
            )}
            {!allExpanded && (
              <button
                onClick={onExpandAll}
                className="w-6 h-6 rounded flex items-center justify-center cursor-pointer transition-colors hover:bg-sol-hover-bg"
                style={{ color: 'var(--sol-text)' }}
                aria-label="Expand all groups"
                title={withKeys('Expand all groups', KEYS.expandAllTasks)}
              >
                <ChevronsDown size={13} />
              </button>
            )}
          </div>
        )}

        {showsDesktopFilters && <div className="shrink-0" style={{ width: 1, height: 16, backgroundColor: 'var(--sol-border)' }} />}

        {isNow ? null : isMobile ? (
          <div ref={filtersRef} className="relative">
            <button
              onClick={() => setFiltersOpen(!filtersOpen)}
              className="touch-reach px-2 py-1 rounded text-ui-sm cursor-pointer"
              aria-expanded={filtersOpen}
              style={{ color: 'var(--sol-text)', border: '1px solid var(--sol-border)' }}
            >
              Filter
            </button>
            {filtersOpen && (
              <div
                className="absolute top-full left-0 mt-1 w-max max-w-[calc(100vw-16px)] p-2.5 rounded-md shadow-md z-10 flex flex-col gap-1.5"
                style={{ backgroundColor: 'var(--sol-bg)', border: '1px solid var(--sol-border)' }}
              >
                <span className="text-ui-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--sol-text)' }}>Workset</span>
                {worksetChips}
                <div className="my-1" style={{ height: 1, backgroundColor: 'var(--sol-border)' }} />
                <span className="text-ui-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--sol-text)' }}>State</span>
                {filterChips}
              </div>
            )}
          </div>
        ) : (
          <>
            {worksetChips}
            <div className="shrink-0" style={{ width: 1, height: 16, backgroundColor: 'var(--sol-border)' }} />
            {filterChips}
          </>
        )}

      </div>

      {isMobile && !isNow && (
        <div className="min-w-0 flex gap-2 overflow-hidden whitespace-nowrap text-ui-sm tabular-nums">
          {PHONE_COUNTS.map(state => stateCounts[state] > 0 && (
            <span key={state} className="flex items-center gap-1" style={{ color: 'var(--sol-text)' }}><StateDot state={state} />{stateCounts[state]} {state}</span>
          ))}
        </div>
      )}

      <div className="ml-auto shrink-0 flex items-center gap-1.5">
        <input
          ref={searchRef}
          type="text"
          placeholder="Search tasks..."
          aria-label="Search tasks"
          title={withKeys('Search tasks', KEYS.searchTasks)}
          value={searchQuery}
          onChange={e => onSearchChange(e.target.value)}
          onKeyDown={e => { if (isImeKey(e.nativeEvent)) return; if (e.key === 'Enter') onSearchSubmit(); if (e.key === 'Escape') searchRef.current?.blur() }}
          className="h-6 pointer-coarse:h-8 px-2 rounded text-ui-sm outline-none focus:border-[var(--sol-focus-border)]"
          style={{
            width: isMobile ? 100 : 120,
            backgroundColor: 'var(--sol-input-bg)',
            color: 'var(--sol-input-fg)',
            border: '1px solid var(--sol-border)',
          }}
        />
        {searchQuery.trim() && (
          <span className="text-ui-sm tabular-nums whitespace-nowrap" style={{ color: searchMatchCount > 0 ? 'var(--sol-blue)' : 'var(--sol-text-faint)' }}>
            {searchMatchCount} match{searchMatchCount !== 1 ? 'es' : ''}
          </span>
        )}
      </div>
    </div>
  )
}
