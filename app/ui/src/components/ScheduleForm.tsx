import { useState, type FormEvent, type ReactNode } from 'react'
import { ConfirmDialog } from './ConfirmDialog'
import { createSchedule, deleteSchedule, updateSchedule, type Schedule } from '../hooks/useSchedules'
import { getProviderUi, startableProviders } from '../lib/providerUi'
import { choosePreset, DEFAULT_CRON, fromCron, PRESET_LABELS, PRESETS, toCron, WEEKDAYS, type Preset } from '../lib/schedulePresets'
import type { Project } from '../types'
import { errorText } from '../lib/apiError'

const CONTROL = 'w-full min-w-0 h-9 px-2 rounded-md text-ui-md border border-[var(--sol-border)] bg-[var(--sol-bg)] text-[var(--sol-text-dark)] outline-none focus:border-[var(--sol-focus-border)]'
const AGENTS = startableProviders.filter((id) => id !== 'shell')

function Field({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="block text-ui-sm font-medium mb-1 text-[var(--sol-text)]">{label}</span>
      {children}
    </label>
  )
}

export function ScheduleForm({ schedule, projects, defaultProject, timeZone, onDone, onCancel }: {
  schedule: Schedule | null
  projects: Project[]
  defaultProject: string
  timeZone: string
  onDone: () => void
  onCancel: () => void
}) {
  const [name, setName] = useState(schedule?.name ?? '')
  const [project, setProject] = useState(schedule?.project ?? defaultProject)
  const [provider, setProvider] = useState(schedule?.provider ?? AGENTS[0])
  const [prompt, setPrompt] = useState(schedule?.prompt ?? '')
  const [session, setSession] = useState(schedule?.session ?? 'new')
  const [when, setWhen] = useState(() => fromCron(schedule?.cron ?? DEFAULT_CRON))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmsDelete, setConfirmsDelete] = useState(false)

  const isProjectGone = !projects.some((p) => p.name === project)

  const submit = async (write: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await write()
      onDone()
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    const input = { name: name.trim().replace(/\s+/g, '-'), project, provider, prompt, cron: toCron(when), session }
    if (!schedule) return void submit(() => createSchedule({ ...input, enabled: true }))
    // The form writes `05 9 * * *` as `5 9 * * *`: that is not a change of the user.
    const old = { ...schedule, cron: toCron(fromCron(schedule.cron)) }
    const changes = Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== old[key as keyof typeof input]))
    if (Object.keys(changes).length === 0) return onDone()
    void submit(() => updateSchedule(schedule.id, changes))
  }

  return (
    <form onSubmit={save} className="flex flex-col min-h-0">
      <div className="px-4 py-3 flex flex-col gap-3 overflow-y-auto">
        <Field label="Name">
          <input
            className={CONTROL} value={name} onChange={(e) => setName(e.target.value)}
            required maxLength={40} pattern="[a-zA-Z0-9][a-zA-Z0-9_ \-]*" title='Letters, digits, "-" and "_"'
            placeholder="nightly-tests" autoCapitalize="none" autoComplete="off" spellCheck={false}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Project">
            <select className={CONTROL} value={project} onChange={(e) => setProject(e.target.value)}>
              {isProjectGone && <option value={project}>{project} (removed)</option>}
              {projects.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Agent">
            <select className={CONTROL} value={provider} onChange={(e) => setProvider(e.target.value)}>
              {AGENTS.map((id) => <option key={id} value={id}>{getProviderUi(id).label}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Prompt">
          <textarea
            className={`${CONTROL} h-auto py-2 resize-y`} style={{ lineHeight: 'var(--lh-normal)' }} rows={5}
            value={prompt} onChange={(e) => setPrompt(e.target.value)} required
          />
        </Field>
        <div className="flex flex-wrap gap-3">
          <Field label="When" className="flex-1">
            <select className={CONTROL} value={when.preset} onChange={(e) => setWhen(choosePreset(when, e.target.value as Preset))}>
              {PRESETS.map((preset) => <option key={preset} value={preset}>{PRESET_LABELS[preset]}</option>)}
            </select>
          </Field>
          {when.preset === 'once' && (
            <Field label="Date" className="flex-1">
              <input className={CONTROL} type="date" required value={when.date} onChange={(e) => setWhen({ ...when, date: e.target.value })} />
            </Field>
          )}
          {when.preset === 'weekly' && (
            <Field label="Day" className="flex-1">
              <select className={CONTROL} value={when.weekday} onChange={(e) => setWhen({ ...when, weekday: Number(e.target.value) })}>
                {WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}
              </select>
            </Field>
          )}
          {when.preset === 'hourly' && (
            <Field label="Minute" className="flex-1">
              <input
                className={CONTROL} type="number" min={0} max={59} required value={when.time.slice(3)}
                onChange={(e) => setWhen({ ...when, time: `${when.time.slice(0, 3)}${e.target.value}` })}
              />
            </Field>
          )}
          {when.preset === 'custom' && (
            <Field label="Cron" className="flex-1">
              <input
                className={`${CONTROL} font-mono`} required value={when.cron} onChange={(e) => setWhen({ ...when, cron: e.target.value })}
                placeholder="minute hour day month weekday" autoCapitalize="none" autoComplete="off" spellCheck={false}
              />
            </Field>
          )}
          {when.preset !== 'hourly' && when.preset !== 'custom' && (
            <Field label="Time" className="flex-1">
              <input className={CONTROL} type="time" required value={when.time} onChange={(e) => setWhen({ ...when, time: e.target.value })} />
            </Field>
          )}
        </div>
        {when.preset !== 'once' && (
          <Field label="Session">
            <select className={CONTROL} value={session} onChange={(e) => setSession(e.target.value as typeof session)}>
              <option value="new">A new session for each run</option>
              <option value="same">All runs in the same session</option>
            </select>
          </Field>
        )}
        <p className="text-ui-sm text-[var(--sol-text)]" style={{ lineHeight: 'var(--lh-normal)' }}>
          {when.preset === 'custom' && 'Minute, hour, day of month, month, day of week: */30 * * * * is each 30 minutes. '}
          {when.preset !== 'once' && (session === 'new'
            ? 'The sessions of the last 3 runs stay open. '
            : 'Each run is a message in that session. If it is closed, the next run opens it again. Its context grows with each run. ')}
          Time zone: {timeZone}.
        </p>
        {error && <p role="alert" className="text-ui-sm text-[var(--sol-red)]">{error}</p>}
      </div>

      <div className="shrink-0 flex items-center gap-2 px-4 h-12 border-t border-[var(--sol-tab-bg)] text-ui-md font-medium">
        {schedule && (
          <button type="button" disabled={busy} onClick={() => setConfirmsDelete(true)} className="px-3 h-8 rounded-md cursor-pointer text-[var(--sol-red)] hover:bg-[var(--sol-hover-bg)]">
            Delete
          </button>
        )}
        <button type="button" disabled={busy} onClick={onCancel} className="ml-auto px-3 h-8 rounded-md cursor-pointer disabled:opacity-50 text-[var(--sol-text)] hover:bg-[var(--sol-hover-bg)]">
          Cancel
        </button>
        <button type="submit" disabled={busy} className="px-3 h-8 rounded-md cursor-pointer bg-[var(--sol-accent)] text-[var(--sol-base3)] disabled:opacity-50">
          Save
        </button>
      </div>

      {schedule && confirmsDelete && (
        <ConfirmDialog
          title={`Delete '${schedule.name}'?`}
          description="Its sessions stay."
          confirmLabel="Delete"
          danger
          onConfirm={() => { void submit(() => deleteSchedule(schedule.id)) }}
          onClose={() => setConfirmsDelete(false)}
        />
      )}
    </form>
  )
}
