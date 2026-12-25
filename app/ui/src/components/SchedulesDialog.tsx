import { useRef, useState } from 'react'
import { Play, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { DialogShell } from './DialogShell'
import { ScheduleForm } from './ScheduleForm'
import { readSchedule, runScheduleNow, updateSchedule, useSchedules, type Schedule, type ScheduleRun } from '../hooks/useSchedules'
import { getProviderUi } from '../lib/providerUi'
import type { Project } from '../types'

const ICON_BUTTON = 'shrink-0 w-8 h-8 flex items-center justify-center rounded-md cursor-pointer text-[var(--sol-text-dim)] hover:bg-[var(--sol-hover-bg)] disabled:opacity-40'

function formatTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString([], {
    weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone,
  })
}

function Run({ run, label = '', timeZone, onOpenSession }: {
  run: ScheduleRun
  label?: string
  timeZone: string
  onOpenSession: (project: string, session: string) => void
}) {
  const { at, project, session, error, newBecause, dueAt, skippedAt, skipReason = 'the last run still worked' } = run
  const time = formatTime(at, timeZone)
  return (
    <>
      {label}{time}{dueAt && ` · late, for ${formatTime(dueAt, timeZone)}`}
      {error && <span className="text-[var(--sol-red)] break-words"> · {error}</span>}
      {!error && project && session && (
        <> · <button type="button" onClick={() => onOpenSession(project, session)} className="cursor-pointer text-[var(--sol-blue)] hover:underline">Open session</button></>
      )}
      {!error && project && !session && ' · session closed'}
      {!error && !project && ' · starting…'}
      {newBecause && <span className="block break-words">New session: {newBecause}</span>}
      {skippedAt && <span className="block text-[var(--sol-orange)] break-words">Skipped {formatTime(skippedAt, timeZone)}: {skipReason}</span>}
    </>
  )
}

function ScheduleRow({ schedule, timeZone, onEdit, onChanged, onOpenSession }: {
  schedule: Schedule
  timeZone: string
  onEdit: () => Promise<void>
  onChanged: () => Promise<void>
  onOpenSession: (project: string, session: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const { id, name, project, provider, session, enabled, nextRun, lastRun, earlierRuns } = schedule

  const act = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } catch (err) {
      toast.error(`${name}: ${err instanceof Error ? err.message : err}`)
    } finally {
      await onChanged()
      setBusy(false)
    }
  }

  return (
    <li className="flex items-start gap-2 px-4 py-2.5 pointer-coarse:py-1.5 border-b border-[var(--sol-tab-bg)]">
      <button
        type="button" role="switch" aria-checked={enabled} aria-label={`${name} on or off`} disabled={busy}
        onClick={() => { void act(() => updateSchedule(id, { enabled: !enabled })) }}
        className="shrink-0 w-10 h-8 rounded-md border border-[var(--sol-border)] text-ui-sm font-semibold cursor-pointer disabled:opacity-50"
        style={{ color: enabled ? 'var(--sol-blue)' : 'var(--sol-text)' }}
      >
        {enabled ? 'On' : 'Off'}
      </button>
      <div className="flex-1 min-w-0 text-ui-sm text-[var(--sol-text)]" style={{ lineHeight: 'var(--lh-normal)' }}>
        <button type="button" disabled={busy} onClick={() => { void act(onEdit) }} title="Edit" className="block w-full text-left truncate cursor-pointer hover:underline">
          <span className="text-ui-md font-semibold text-[var(--sol-text-dark)]">{name}</span>
          {' '}{project} · {getProviderUi(provider).label}{session === 'same' && ' · same session'}
        </button>
        <div>{nextRun ? `Next ${formatTime(nextRun, timeZone)}` : enabled ? 'Its time is over' : 'Off'}</div>
        <div>{lastRun ? <Run run={lastRun} label="Last " timeZone={timeZone} onOpenSession={onOpenSession} /> : 'Never ran'}</div>
        {earlierRuns.length > 0 && (
          <details>
            <summary className="w-fit cursor-pointer hover:underline">Earlier runs ({earlierRuns.length})</summary>
            <ul>
              {earlierRuns.map((run) => <li key={run.at}><Run run={run} timeZone={timeZone} onOpenSession={onOpenSession} /></li>)}
            </ul>
          </details>
        )}
      </div>
      <button
        type="button" aria-label={`Run ${name} now`} title="Run now" disabled={busy} className={ICON_BUTTON}
        onClick={() => { void act(() => runScheduleNow(id)) }}
      >
        <Play size={14} />
      </button>
    </li>
  )
}

export function SchedulesDialog({ projects, activeProject, onOpenSession, onClose }: {
  projects: Project[]
  activeProject: string
  onOpenSession: (project: string, session: string) => void
  onClose: () => void
}) {
  const { data, error, refresh } = useSchedules()
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null)
  const lastOpenRef = useRef(0)
  // The list on the screen, and the answer to an earlier click, can be from before the last save.
  const edit = async (id: string) => {
    const click = ++lastOpenRef.current
    const schedule = await readSchedule(id)
    if (click === lastOpenRef.current) setEditing(schedule)
  }
  const title = editing === null ? 'Schedules' : editing === 'new' ? 'New schedule' : 'Edit schedule'

  return (
    <DialogShell
      onClose={onClose} dismissOnOverlayClick={editing === null} ariaLabelledBy="schedules-title"
      className="rounded-xl w-full mx-3 flex flex-col overflow-hidden" style={{ maxWidth: 520, maxHeight: '85dvh' }}
    >
      <div className="shrink-0 flex items-center gap-1 pl-4 pr-2 h-11 border-b border-[var(--sol-tab-bg)]">
        <h2 id="schedules-title" className="flex-1 text-ui-lg font-semibold text-[var(--sol-text-dark)]">{title}</h2>
        {data && editing === null && (
          <button type="button" onClick={() => { lastOpenRef.current++; setEditing('new') }} aria-label="New schedule" title="New schedule" className={ICON_BUTTON}>
            <Plus size={15} />
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Close" className={ICON_BUTTON}><X size={15} /></button>
      </div>

      {data && editing !== null ? (
        <ScheduleForm
          schedule={editing === 'new' ? null : editing}
          projects={projects}
          defaultProject={activeProject}
          timeZone={data.timeZone}
          onDone={() => { setEditing(null); void refresh() }}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <div className="overflow-y-auto text-ui-md text-[var(--sol-text)]">
          {error && <p role="alert" className="px-4 py-3 text-[var(--sol-red)] break-words">{error.message}</p>}
          {data?.schedules.length === 0 && <p className="px-4 py-6 text-center">No schedules</p>}
          <ul>
            {data?.schedules.map((schedule) => (
              <ScheduleRow
                key={schedule.id} schedule={schedule} timeZone={data.timeZone}
                onEdit={() => edit(schedule.id)} onChanged={refresh} onOpenSession={onOpenSession}
              />
            ))}
          </ul>
          {data && (
            <p className="px-4 py-3 text-ui-sm" style={{ lineHeight: 'var(--lh-normal)' }}>
              Times are in {data.timeZone}. A run that the server missed starts late, up to 12 hours.
            </p>
          )}
        </div>
      )}
    </DialogShell>
  )
}
