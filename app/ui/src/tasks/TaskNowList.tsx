import { useCallback, useEffect, useMemo, useState } from 'react'
import { StateMark } from '../components/StateMark'
import { shortAge } from '../lib/shortAge'
import { SessionGroupLabel } from '../workspace/SessionGroupLabel'
import { StateDot } from './shared/StateDot'
import { NOW_GROUPS, type NowGroup, type NowRow } from './nowRows'
import type { TaskGraphModel } from './taskGraphModel'
import { keepTaskPlace, taskPlace } from './taskPlaces'

function Row({ row: { task, agent, look }, group, milestone, isOpen, onOpen }: {
  row: NowRow
  group: NowGroup
  milestone?: string
  isOpen: boolean
  onOpen: (id: string) => void
}) {
  const waits = group === 'Needs you' || group === 'Your turn'
  const label = group === 'Needs you' ? look?.label : undefined
  const notice = waits ? look?.notice : undefined
  const end = agent ?? (group === 'Blocked' ? task.blockReason?.replaceAll('-', ' ') : undefined)
  return (
    <button
      type="button"
      data-task-id={task.id}
      data-lines={label || notice ? 2 : 1}
      data-selected={isOpen || undefined}
      onClick={() => onOpen(task.id)}
      className="session-row list-row flex items-start gap-1.5 px-1.5 py-[3px] text-ui-md text-left"
      style={{ width: 'calc(100% - 8px)', color: 'var(--sol-text)' }}
    >
      {look
        ? <StateMark kind={look.kind} label={look.label} />
        : <span className="shrink-0 w-3 mt-[5px] flex justify-center"><StateDot state={task.state} /></span>}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 h-[18px]">
          <span className={`min-w-0 truncate ${waits ? 'font-semibold' : 'font-medium'}`} title={task.title}>{task.title}</span>
          {milestone && <span className="session-line-end min-w-0 truncate text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>{milestone}</span>}
          <span className="ml-auto shrink-0 flex items-center gap-1.5 text-ui-xs" style={{ color: 'var(--sol-text-faint)' }}>
            {end && <span className="truncate max-w-[14ch]" title={end}>{end}</span>}
            {look && look.since > 0 && <span className="min-w-[20px] text-right tabular-nums">{shortAge(look.since)}</span>}
          </span>
        </span>
        {(label || notice) && (
          <span className="block truncate text-ui-sm" style={{ lineHeight: 'var(--lh-tight)' }} title={notice ?? label}>
            {label && <span className="font-semibold mr-1.5" style={{ color: look?.kind === 'crashed' ? 'var(--sol-red)' : 'var(--sol-orange)' }}>{label}</span>}
            {notice}
          </span>
        )}
      </span>
    </button>
  )
}

export function TaskNowList({ projectName, graph, groups, isSearching, openTaskId, onOpen }: {
  projectName: string
  graph: TaskGraphModel
  groups: Map<NowGroup, NowRow[]>
  isSearching: boolean
  openTaskId?: string | null
  onOpen: (id: string) => void
}) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(tick => tick + 1), 60_000)
    return () => clearInterval(id)
  }, [])
  const shown = useMemo(() => NOW_GROUPS.filter(group => groups.get(group)!.length > 0), [groups])

  const restoreScroll = useCallback((el: HTMLDivElement | null) => { if (el) el.scrollTop = taskPlace(projectName).nowScrollTop }, [projectName])

  if (shown.length === 0) {
    return <div className="flex h-full items-center justify-center text-ui-md" style={{ color: 'var(--sol-text)' }}>{isSearching ? 'No task matches the search' : 'No task runs, waits or can start'}</div>
  }
  return (
    <div
      ref={restoreScroll}
      className="h-full overflow-y-auto py-1"
      data-testid="tasks-now"
      onScroll={e => keepTaskPlace(projectName, { nowScrollTop: e.currentTarget.scrollTop })}
    >
      {shown.map(group => {
        const rows = groups.get(group)!
        const wait = group === 'Needs you' ? 'needs-you' : group === 'Your turn' ? 'ready' : null
        return (
          <section key={group} aria-label={group} className="not-first:mt-2">
            <div className="session-group"><SessionGroupLabel name={group} waits={wait ? rows.map(() => wait) : []} total={rows.length} /></div>
            {rows.map(row => (
              <Row
                key={`${row.task.id}:${row.agent ?? ''}`}
                row={row}
                group={group}
                milestone={row.task.parent ? graph.tasks.get(row.task.parent)?.title : undefined}
                isOpen={openTaskId === row.task.id}
                onOpen={onOpen}
              />
            ))}
          </section>
        )
      })}
    </div>
  )
}
