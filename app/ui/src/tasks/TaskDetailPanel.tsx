import { useMemo, useCallback, useEffect, useRef, useState } from 'react'
import { X, ExternalLink, Terminal, Tag, FileCode, Link2, ChevronRight, FileText, FolderGit2, FolderOpen, GitBranch } from 'lucide-react'
import { useIsMobile } from '../hooks/useIsMobile'
import { useBackLayer } from '../hooks/useBackLayer'
import type { TaskV2, TaskState, Priority, RawTaskV2 } from './model/taskModel'
import type { UpdateTask } from './hooks/useTaskData'
import { STATE_COLORS } from './taskGraphConstants'
import { STATE_PRIORITY } from './taskGraphModel'
import { StateDot } from './shared/StateDot'
import { InlineEdit } from './shared/InlineEdit'
import { isTaskScreenKey } from './taskKeys'
import { lookOf, type AgentLooks } from './agentLook'
import { ProviderIcon } from '../components/SessionIcons'
import { agentProviders, getProviderUi } from '../lib/providerUi'
import { StateGlyph } from '../components/StateMark'

const ALL_STATES: { value: TaskState; label: string }[] = [
  { value: 'ready', label: 'Ready' },
  { value: 'running', label: 'Running' },
  { value: 'done', label: 'Done' },
  { value: 'blocked', label: 'Blocked' },
  { value: 'cancelled', label: 'Cancelled' },
]

const ALL_PRIORITIES: { value: Priority; label: string; color?: string }[] = [
  { value: 'critical', label: 'Critical', color: 'var(--sol-red)' },
  { value: 'high', label: 'High', color: 'var(--sol-orange)' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low', color: 'var(--sol-base1)' },
]

const ESTIMATE_OPTIONS = [
  { value: '', label: 'None' },
  { value: 'xs', label: 'XS' },
  { value: 's', label: 'S' },
  { value: 'm', label: 'M' },
  { value: 'l', label: 'L' },
  { value: 'xl', label: 'XL' },
]

function SectionHeader({ children, divider = true }: { children: React.ReactNode; divider?: boolean }) {
  return (
    <div className={divider ? 'mb-1' : ''}>
      <div
        className="text-ui-xs font-semibold uppercase tracking-[0.06em]"
        style={{ color: 'var(--sol-text)' }}
      >
        {children}
      </div>
      {divider && <div className="mt-1" style={{ height: 1, backgroundColor: 'var(--sol-border)' }} />}
    </div>
  )
}

function Breadcrumb({ task, allTasks, onSelectTask }: {
  task: TaskV2
  allTasks: Map<string, TaskV2>
  onSelectTask: (id: string) => void
}) {
  const ancestors: { id: string; title: string }[] = []
  let current = task.parent
  const visited = new Set<string>()
  while (current && !visited.has(current)) {
    visited.add(current)
    const t = allTasks.get(current)
    if (!t) break
    ancestors.unshift({ id: current, title: t.title })
    current = t.parent
  }
  if (ancestors.length === 0) return null

  return (
    <div className="flex items-center gap-1 flex-wrap text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>
      {ancestors.map((a, i) => (
        <span key={a.id} className="flex items-center gap-1">
          {i > 0 && <ChevronRight size={10} />}
          <button
            onClick={() => onSelectTask(a.id)}
            className="cursor-pointer transition-colors hover:text-[var(--sol-base01)]"
            style={{ color: 'var(--sol-text-faint)' }}
          >
            {a.title}
          </button>
        </span>
      ))}
    </div>
  )
}

function DepRow({ task, onSelect }: { task: TaskV2; onSelect: (id: string) => void }) {
  return (
    <button
      onClick={() => onSelect(task.id)}
      className="flex items-center gap-2 w-full text-left px-2 py-1 rounded cursor-pointer transition-colors hover:bg-sol-hover-bg"
    >
      <StateDot state={task.state} />
      <span className="flex-1 truncate text-ui-md" title={task.title}>{task.title}</span>
      <span className="text-ui-xs font-medium shrink-0" style={{ color: STATE_COLORS[task.state] }}>
        {task.state}
      </span>
    </button>
  )
}

function getLeafDescendants(taskId: string, allTasks: Map<string, TaskV2>): TaskV2[] {
  const children = Array.from(allTasks.values()).filter(t => t.parent === taskId)
  if (children.length === 0) return []
  const leaves: TaskV2[] = []
  const stack = [...children]
  while (stack.length > 0) {
    const t = stack.pop()!
    const grandchildren = Array.from(allTasks.values()).filter(c => c.parent === t.id)
    if (grandchildren.length === 0) {
      leaves.push(t)
    } else {
      stack.push(...grandchildren)
    }
  }
  return leaves
}

function ChildrenProgressBar({ leaves }: { leaves: TaskV2[] }) {
  if (leaves.length === 0) return null
  const counts: Record<string, number> = { done: 0, running: 0, ready: 0, blocked: 0, cancelled: 0 }
  for (const t of leaves) counts[t.state] = (counts[t.state] ?? 0) + 1
  const segments = ['done', 'running', 'ready', 'blocked', 'cancelled']
    .filter(s => counts[s] > 0)
    .map(s => ({ state: s, pct: (counts[s] / leaves.length) * 100 }))

  return (
    <div>
      <div className="flex rounded overflow-hidden" style={{ height: 4, backgroundColor: 'var(--sol-subtle-bg)' }}>
        {segments.map(seg => (
          <div
            key={seg.state}
            style={{ width: `${seg.pct}%`, backgroundColor: STATE_COLORS[seg.state], transition: 'width 300ms ease-out' }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1">
        {segments.map(seg => (
          <span key={seg.state} className="inline-flex items-center gap-1 text-ui-xs" style={{ color: 'var(--sol-text-faint)' }}>
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: STATE_COLORS[seg.state] }} />
            {counts[seg.state]} {seg.state}
          </span>
        ))}
      </div>
    </div>
  )
}

export type StartAgent = (provider: string, task: TaskV2) => Promise<void>

export type TaskDetailPanelProps = {
  onStartAgent?: StartAgent
  task: TaskV2
  allTasks: Map<string, TaskV2>
  onClose: () => void
  onSelectTask: (id: string) => void
  onOpenTerminal?: (handle: string) => void
  onOpenFile?: (path: string) => void
  onOpenWorktree?: (slug: string) => void
  agentLooks: AgentLooks
  activeSession?: string | null
  updateTask: UpdateTask
  width?: number
  isResizing?: boolean
  onResizeStart?: (e: React.MouseEvent) => void
}

export function TaskDetailPanel({
  task,
  allTasks,
  onClose,
  onSelectTask,
  onOpenTerminal,
  onStartAgent,
  onOpenFile,
  onOpenWorktree,
  agentLooks,
  activeSession,
  updateTask,
  width = 380,
  isResizing = false,
  onResizeStart,
}: TaskDetailPanelProps) {
  const isMobile = useIsMobile()
  const panelRef = useRef<HTMLDivElement>(null)
  const [startingId, setStartingId] = useState<string | null>(null)
  useBackLayer(isMobile, onClose)

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isTaskScreenKey(e)) onClose()
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])

  const patch = useCallback((field: string, value: unknown) => {
    updateTask(task.id, { [field]: value } as Partial<RawTaskV2>)
  }, [task.id, updateTask])

  const taskId = task.id
  const children = useMemo(() => {
    const kids = Array.from(allTasks.values()).filter(t => t.parent === taskId)
    return kids.sort((a, b) => {
      const sp = STATE_PRIORITY[a.state] - STATE_PRIORITY[b.state]
      return sp !== 0 ? sp : a.title.localeCompare(b.title)
    })
  }, [allTasks, taskId])

  const leafDescendants = useMemo(
    () => children.length > 0 ? getLeafDescendants(taskId, allTasks) : [],
    [taskId, allTasks, children.length],
  )

  const deps = task.depends
    .map(id => allTasks.get(id))
    .filter((t): t is TaskV2 => !!t)

  const dependents = Array.from(allTasks.values())
    .filter(t => t.depends.includes(task.id))

  const stateOptions = ALL_STATES.map(s => ({
    ...s,
    color: STATE_COLORS[s.value],
  }))

  // Before the first list of sessions an agent can be at work that is not known yet.
  const canStart = task.state === 'ready' && children.length === 0 && deps.every(dep => dep.state === 'done' || dep.state === 'cancelled') && agentLooks !== null && !task.agents.some(agent => agentLooks.has(agent))

  const content = (
    <div className="flex flex-col gap-4 p-4 text-ui-md" style={{ color: 'var(--sol-text)' }}>
      <div className="flex items-center justify-between gap-2">
        <Breadcrumb task={task} allTasks={allTasks} onSelectTask={onSelectTask} />
        <span
          className="shrink-0 text-ui-sm px-1.5 py-0.5 rounded"
          style={{
            fontFamily: 'var(--font-mono)',
            color: 'var(--sol-text-dim)',
            backgroundColor: 'var(--sol-subtle-bg)',
          }}
        >
          {task.id}
        </span>
      </div>

      <InlineEdit
        value={task.title}
        onSave={v => patch('title', v)}
        displayClassName="text-ui-2xl font-bold tracking-[-0.02em] leading-tight"
        className="text-ui-2xl font-bold tracking-[-0.02em]"
      />

      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <SectionHeader divider={false}>State</SectionHeader>
          {children.length > 0 ? (
            <span className="text-ui-sm font-semibold capitalize" style={{ color: STATE_COLORS[task.state] }} title="The state of a group follows its tasks">
              {task.state}
            </span>
          ) : (
            <InlineEdit
              value={task.state}
              onSave={v => patch('state', v)}
              type="dropdown"
              options={stateOptions}
              displayClassName="text-ui-sm font-semibold"
            />
          )}
        </div>
        {task.state === 'blocked' && task.blockReason && (
          <div className="flex items-center gap-1.5">
            <SectionHeader divider={false}>Reason</SectionHeader>
            <span className="text-ui-sm font-semibold" style={{ color: STATE_COLORS.blocked }}>
              {task.blockReason.replaceAll('-', ' ')}
            </span>
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <SectionHeader divider={false}>Priority</SectionHeader>
          <InlineEdit
            value={task.priority}
            onSave={v => patch('priority', v)}
            type="dropdown"
            options={ALL_PRIORITIES}
            displayClassName="text-ui-sm font-semibold"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <SectionHeader divider={false}>Estimate</SectionHeader>
          <InlineEdit
            value={task.estimate ?? ''}
            onSave={v => patch('estimate', v || null)}
            type="dropdown"
            options={ESTIMATE_OPTIONS}
            displayClassName="text-ui-sm font-semibold"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <SectionHeader divider={false}>Workset</SectionHeader>
          <span className="text-ui-sm font-semibold capitalize" style={{ color: 'var(--sol-text)' }}>
            {task.workset}
          </span>
        </div>
      </div>

      {canStart && onStartAgent && (
        <div className="flex flex-wrap items-center gap-2">
          {agentProviders.map(provider => (
            <button
              key={provider}
              type="button"
              disabled={startingId === task.id}
              onClick={() => {
                setStartingId(task.id)
                void onStartAgent(provider, task).finally(() => setStartingId(null))
              }}
              title={`Start ${getProviderUi(provider).label} on this task in ${task.worktreeStatus?.active ? `the worktree ${task.worktree}` : 'the main folder'}`}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-ui-sm cursor-pointer disabled:cursor-default disabled:opacity-60 transition-colors hover:bg-sol-hover-bg"
              style={{ border: '1px solid var(--sol-border)' }}
            >
              <ProviderIcon provider={provider} className="w-3 h-3" />
              Start {getProviderUi(provider).label}
            </button>
          ))}
        </div>
      )}

      {/* The attached session has the action too, because its terminal can be hidden. */}
      {task.agents.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionHeader>{task.agents.length > 1 ? 'Agents' : 'Agent'}</SectionHeader>
          {task.agents.map(agent => {
            const look = agentLooks && lookOf(agentLooks, agent)
            const isLive = !!agentLooks?.has(agent)
            const isActive = !!activeSession && agent === activeSession
            return (
              <div key={agent} className="flex items-center gap-2 flex-wrap">
                {look && <StateGlyph kind={look.kind} />}
                <span className="font-mono" style={{ color: isLive ? 'var(--sol-text)' : 'var(--sol-text-faint)' }}>
                  {agent}
                </span>
                {look && <span className="text-ui-sm" style={{ color: 'var(--sol-text)' }}>{look.label}</span>}
                {isActive && (
                  <span
                    className="text-ui-2xs font-semibold uppercase tracking-[0.04em] px-1.5 py-0.5 rounded"
                    style={{ color: 'var(--sol-green)', backgroundColor: 'color-mix(in srgb, var(--sol-green) 10%, transparent)' }}
                  >
                    Attached
                  </span>
                )}
                {isLive && onOpenTerminal && (
                  <button
                    onClick={() => onOpenTerminal(agent)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-ui-sm cursor-pointer transition-colors hover:bg-sol-hover-bg"
                    style={{ border: '1px solid var(--sol-border)' }}
                  >
                    <Terminal size={12} />
                    {isActive ? 'Show Terminal' : 'Open Terminal'}
                  </button>
                )}
                {look?.notice && (
                  <p className="basis-full pl-5 text-ui-sm line-clamp-3" style={{ color: 'var(--sol-text)' }} title={look.notice}>{look.notice}</p>
                )}
              </div>
            )
          })}
        </div>
      )}

      {task.worktree && (
        <div className="flex flex-col gap-1">
          <SectionHeader>Worktree</SectionHeader>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <FolderGit2 size={12} style={{ color: task.worktreeStatus?.active ? 'var(--sol-green)' : 'var(--sol-text)' }} />
              <span className="font-mono text-ui-md" style={{ color: 'var(--sol-text)' }}>{task.worktree}</span>
              {task.worktreeStatus?.active && (
                <span
                  className="text-ui-2xs font-semibold uppercase tracking-[0.04em] px-1.5 py-0.5 rounded"
                  style={{ color: 'var(--sol-green)', backgroundColor: 'color-mix(in srgb, var(--sol-green) 10%, transparent)' }}
                >
                  Active
                </span>
              )}
              {task.worktreeStatus?.active && onOpenWorktree && (
                <button
                  onClick={() => onOpenWorktree(task.worktree!)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-ui-sm cursor-pointer transition-colors hover:bg-sol-hover-bg"
                  style={{ border: '1px solid var(--sol-border)' }}
                >
                  <FolderOpen size={12} />
                  Show Files
                </button>
              )}
            </div>
            {task.worktreeStatus?.active && (
              <>
                <div className="flex items-center gap-2 text-ui-sm" style={{ color: 'var(--sol-text)' }}>
                  <GitBranch size={11} style={{ color: 'var(--sol-text)' }} />
                  <span className="font-mono">{task.worktreeStatus.branch}</span>
                  {task.worktreeStatus.dirty && (
                    <span
                      className="text-ui-2xs font-semibold uppercase tracking-[0.04em] px-1 py-px rounded"
                      style={{ color: 'var(--sol-warning)', backgroundColor: 'color-mix(in srgb, var(--sol-warning) 10%, transparent)' }}
                    >
                      Modified
                    </span>
                  )}
                </div>
                {(task.worktreeStatus.ahead > 0 || task.worktreeStatus.behind > 0) && (
                  <div className="flex items-center gap-3 text-ui-xs" style={{ color: 'var(--sol-text-faint)' }}>
                    {task.worktreeStatus.ahead > 0 && (
                      <span className="tabular-nums">&uarr;{task.worktreeStatus.ahead} ahead</span>
                    )}
                    {task.worktreeStatus.behind > 0 && (
                      <span className="tabular-nums">&darr;{task.worktreeStatus.behind} behind</span>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {task.tags.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionHeader>Tags</SectionHeader>
          <div className="flex items-center gap-1.5 flex-wrap">
            {task.tags.map(tag => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-ui-sm"
                style={{
                  backgroundColor: 'var(--sol-subtle-bg)',
                  color: 'var(--sol-base01)',
                }}
              >
                <Tag size={10} />
                {tag}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <SectionHeader>Description</SectionHeader>
        <InlineEdit
          value={task.description ?? ''}
          onSave={v => patch('description', v || null)}
          type="textarea"
          placeholder="Add description..."
          displayClassName="whitespace-pre-wrap"
        />
      </div>

      {task.acceptCriteria.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionHeader>Acceptance Criteria</SectionHeader>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            {task.acceptCriteria.map((criterion, i) => <li key={i}>{criterion}</li>)}
          </ul>
        </div>
      )}

      {children.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionHeader>Children ({children.length})</SectionHeader>
          {leafDescendants.length > 0 && (
            <div className="mb-1">
              <div className="text-ui-sm mb-1" style={{ color: 'var(--sol-text)' }}>
                {leafDescendants.filter(t => t.state === 'done').length}/{leafDescendants.length} done
              </div>
              <ChildrenProgressBar leaves={leafDescendants} />
            </div>
          )}
          {children.map(child => (
            <DepRow key={child.id} task={child} onSelect={onSelectTask} />
          ))}
        </div>
      )}

      {deps.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionHeader>Dependencies ({deps.length})</SectionHeader>
          {deps.map(dep => (
            <DepRow key={dep.id} task={dep} onSelect={onSelectTask} />
          ))}
        </div>
      )}

      {dependents.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionHeader>Dependents ({dependents.length})</SectionHeader>
          {dependents.map(dep => (
            <DepRow key={dep.id} task={dep} onSelect={onSelectTask} />
          ))}
        </div>
      )}

      {task.scope.length > 0 && (
        <div className="flex flex-col gap-1">
          <SectionHeader>Scope</SectionHeader>
          {task.scope.map((s, i) => (
            <div
              key={i}
              className="flex items-center gap-1.5 px-2 py-0.5 rounded text-ui-sm font-mono"
              style={{ backgroundColor: 'var(--sol-header-bg)', color: 'var(--sol-base01)' }}
            >
              <FileCode size={12} />
              {s}
            </div>
          ))}
        </div>
      )}

      {task.design && (
        <div className="flex flex-col gap-1">
          <SectionHeader>Design Doc</SectionHeader>
          {/^https?:\/\//.test(task.design) ? (
            <a
              href={task.design}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-ui-md transition-colors hover:underline"
              style={{ color: 'var(--sol-blue)' }}
            >
              <Link2 size={12} />
              {task.design}
              <ExternalLink size={10} />
            </a>
          ) : (
            <button
              onClick={() => onOpenFile?.(task.design!)}
              className="inline-flex items-center gap-1.5 text-ui-md cursor-pointer transition-colors hover:underline text-left"
              style={{ color: 'var(--sol-blue)' }}
            >
              <FileText size={12} />
              {task.design}
            </button>
          )}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <SectionHeader>Notes</SectionHeader>
        <InlineEdit
          value={task.note ?? ''}
          onSave={v => patch('note', v || null)}
          type="textarea"
          placeholder="Add notes..."
          displayClassName="whitespace-pre-wrap"
        />
      </div>
    </div>
  )

  if (isMobile) {
    return (
      <>
        <div
          className="absolute inset-0 z-10"
          style={{ backgroundColor: 'var(--sol-overlay-bg)' }}
          onClick={onClose}
          aria-hidden
        />
        <div
          ref={panelRef}
          role="complementary"
          aria-label="Task details"
          className="absolute bottom-0 left-0 right-0 rounded-t-xl shadow-lg overflow-y-auto z-20"
          style={{
            maxHeight: '75vh',
            backgroundColor: 'var(--sol-bg)',
            borderTop: '1px solid var(--sol-border)',
            animation: 'panel-slide-up 200ms cubic-bezier(0.16, 1, 0.3, 1) both',
          }}
        >
          <div className="sticky top-0 z-10" style={{ backgroundColor: 'var(--sol-bg)' }}>
            <div className="flex justify-center pt-2 pb-1 cursor-pointer" onClick={onClose}>
              <div className="w-10 h-1 rounded-full" style={{ backgroundColor: 'var(--sol-base1)' }} />
            </div>
            <div
              className="flex items-center justify-between px-4 pb-2"
              style={{ borderBottom: '1px solid var(--sol-border)' }}
            >
              <span className="flex items-center gap-2">
                <span className="text-ui-xs font-semibold uppercase tracking-[0.06em]" style={{ color: 'var(--sol-text)' }}>
                  Task Details
                </span>
              </span>
              <button
                onClick={onClose}
                className="w-7 h-7 flex items-center justify-center rounded cursor-pointer transition-colors hover:bg-sol-hover-bg"
                style={{ color: 'var(--sol-text)' }}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
          </div>
          {content}
        </div>
      </>
    )
  }

  return (
    <div
      ref={panelRef}
      role="complementary"
      aria-label="Task details"
      className="absolute top-9 right-0 bottom-0 z-20 flex flex-col shadow-lg"
      style={{
        width,
        maxWidth: 'calc(100% - 48px)',
        backgroundColor: 'var(--sol-bg)',
        borderLeft: '1px solid var(--sol-border)',
        boxShadow: 'var(--elevation-3)',
        animation: 'panel-slide-right 200ms cubic-bezier(0.16, 1, 0.3, 1) both',
      }}
    >
      {onResizeStart && (
        <div
          role="separator"
          aria-label="Resize task details"
          aria-orientation="vertical"
          onMouseDown={(e) => { e.stopPropagation(); onResizeStart(e) }}
          className="absolute top-0 bottom-0 left-0 z-20 w-2 -translate-x-1/2 cursor-col-resize"
          style={{ touchAction: 'none' }}
        >
          <div
            className="absolute top-0 bottom-0 left-1/2 w-px"
            style={{
              backgroundColor: isResizing ? 'var(--sol-accent)' : 'var(--sol-border)',
              transform: 'translateX(-0.5px)',
              transition: 'background-color var(--transition-fast)',
            }}
          />
        </div>
      )}
      <div
        className="flex items-center justify-between px-3 shrink-0"
        style={{ height: 36, backgroundColor: 'var(--sol-bg)', borderBottom: '1px solid var(--sol-border)' }}
      >
        <span className="flex items-center gap-2">
          <span className="text-ui-xs font-semibold uppercase tracking-[0.06em]" style={{ color: 'var(--sol-text)' }}>
            Task Details
          </span>
        </span>
        <button
          onClick={onClose}
          className="w-6 h-6 flex items-center justify-center rounded cursor-pointer transition-colors hover:bg-sol-hover-bg"
          style={{ color: 'var(--sol-text)' }}
          title="Close (Esc)"
          aria-label="Close task details"
        >
          <X size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {content}
      </div>
    </div>
  )
}
