import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { Workspace } from './workspace/WorkspaceScreen'
import { useProjects, useSessionCounts, useUsage, removeProject, reorderProjects, type SessionCounts } from './hooks/useApi'
import { useActiveWorktree } from './hooks/useActiveWorktree'
import { AddProjectDialog } from './components/AddProjectDialog'
import { SchedulesDialog } from './components/SchedulesDialog'
import { ConfirmDialog } from './components/ConfirmDialog'
import { UsageQuotaRail } from './components/UsageQuotaRail'
import { MobileUsageIndicator } from './components/MobileUsageIndicator'
import { NextUp } from './components/NextUp'
import { NotificationBell } from './components/NotificationBell'
import { ChannelsHeaderButton } from './components/WeChatLoginDialog'
import { useAttention, type AttentionItem } from './hooks/useAttention'
import { syncPush } from './lib/webPush'
import { usePushNavigation } from './hooks/usePushNavigation'
import { useVoice } from './hooks/useVoice'
import { dictate } from './chat/dictation'
import { useVersionNotice } from './hooks/useVersionNotice'
import { useSpeech } from './hooks/useSpeech'
import { speechTextFor } from './lib/attentionContent'
import { useKeyboardViewport } from './hooks/useKeyboardViewport'
import { useIsMobile } from './hooks/useIsMobile'
import { store } from './lib/storage'
import { SkinPicker } from './components/SkinPicker'
import { toggleTheme } from './lib/theme'
import { toastFailure } from './lib/write'
import { Sun, Moon } from 'lucide-react'
import { Toaster } from 'sonner'
import type { WorkspaceVisibilityReport, AttachSessionIntent } from './workspace/visibility'
import type { Project } from './types'
import type { SessionWait } from './workspace/sessionGroups'

const STORAGE_KEY = 'yaco-ui-state'
const NO_COUNTS: SessionCounts = {}
// Below the tab bar and the pane header of a phone, so that both stay in reach.
const MOBILE_TOAST_OFFSET = { top: 80 }

function loadProject(): string {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      // Tolerate old shape { view, project } — just read project
      const p = parsed.project ?? ''
      return p === 'all' ? '' : p
    }
  } catch { /* ignore */ }
  return ''
}

function saveProject(project: string) {
  store(STORAGE_KEY, JSON.stringify({ project }))
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function moveItem<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex) return items
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

const CLOCK_PILL = { backgroundColor: 'var(--sol-base02)', color: 'var(--sol-base2)', boxShadow: 'var(--elevation-1)' }

function Clock({ onPulse }: { onPulse?: (type: 'light' | 'strong') => void }) {
  const [now, setNow] = useState(() => new Date())
  const lastPulseMinRef = useRef(-1)

  useEffect(() => {
    // Align to minute boundary so we never skip :00/:15/:30/:45
    const tick = () => setNow(new Date())
    const msToNextMin = (60 - new Date().getSeconds()) * 1000
    const timeout = setTimeout(() => {
      tick()
      const id = setInterval(tick, 60_000)
      cleanup = () => clearInterval(id)
    }, msToNextMin)
    let cleanup = () => clearTimeout(timeout)
    return () => cleanup()
  }, [])

  useEffect(() => {
    if (!onPulse) return
    const m = now.getMinutes()
    if (m === lastPulseMinRef.current) return
    if (document.visibilityState !== 'visible') return

    if (m === 0 || m === 30) {
      lastPulseMinRef.current = m
      onPulse('strong')
    } else if (m === 15 || m === 45) {
      lastPulseMinRef.current = m
      onPulse('light')
    }
  }, [now, onPulse])

  const weekday = now.toLocaleDateString('en-US', { weekday: 'short' })
  const monthDay = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const dateStr = `${weekday} ${monthDay}`

  return (
    <span className="flex items-center gap-1.5">
      <span className="text-ui-lg tracking-tight" style={{ color: 'var(--sol-text-dim)' }}>{dateStr}</span>
      <span
        className="text-ui-lg tabular-nums rounded-lg px-2.5 py-0.5"
        style={CLOCK_PILL}
      >
        {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </span>
    </span>
  )
}

function App() {
  useKeyboardViewport()
  useVersionNotice()
  const isMobile = useIsMobile()
  const [projectName, setProjectName] = useState<string>(loadProject)
  const [projectOrder, setProjectOrder] = useState<string[]>([])
  const [pulseType, setPulseType] = useState<'none' | 'light' | 'strong'>('none')
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const handlePulse = useCallback((type: 'light' | 'strong') => {
    clearTimeout(pulseTimerRef.current)
    setPulseType(type)
    pulseTimerRef.current = setTimeout(() => setPulseType('none'), type === 'light' ? 3000 : 4000)
  }, [])

  const { data: projects, error: projectsError, refresh: refreshProjects } = useProjects()
  const { data: sessionCounts } = useSessionCounts()
  const usage = useUsage()
  const [showAddDialog, setShowAddDialog] = useState(false)
  const [showSchedules, setShowSchedules] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState<Project | null>(null)

  // App/Workspace bridge state
  const [visibilityReport, setVisibilityReport] = useState<WorkspaceVisibilityReport | null>(null)
  const [attachIntent, setAttachIntent] = useState<AttachSessionIntent | null>(null)
  // The one voice. A dictation for Chat goes on while a project switch remounts the workspace.
  const voice = useVoice(dictate)
  // Stable, App-owned top-bar slot the workspace portals its desktop voice control
  // into (the control lives inside the workspace provider; the slot is App chrome).
  const [voiceSlot, setVoiceSlot] = useState<HTMLSpanElement | null>(null)

  // Reconcile saved project order with the live project list (adjust during render).
  const [prevProjects, setPrevProjects] = useState(projects)
  if (projects !== prevProjects) {
    setPrevProjects(projects)
    if (projects) {
      const names = projects.map((project) => project.name)
      setProjectOrder((currentOrder) => {
        const remaining = new Set(names)
        const nextOrder = currentOrder.filter((name) => remaining.delete(name))
        nextOrder.push(...names.filter((name) => remaining.has(name)))
        return arraysEqual(currentOrder, nextOrder) ? currentOrder : nextOrder
      })
    }
  }

  const orderedProjects = useMemo(() => {
    if (!projects) return []
    if (projectOrder.length === 0) return projects
    const byName = new Map(projects.map((project) => [project.name, project]))
    const ordered = projectOrder
      .map((name) => byName.get(name))
      .filter((project): project is Project => Boolean(project))
    for (const project of projects) {
      if (!projectOrder.includes(project.name)) {
        ordered.push(project)
      }
    }
    return ordered
  }, [projectOrder, projects])

  // Resolve active project — fall back to first project if saved one doesn't exist
  const activeProject = useMemo(() => {
    if (projectName && orderedProjects.some(p => p.name === projectName)) return projectName
    return orderedProjects[0]?.name ?? ''
  }, [projectName, orderedProjects])

  const { worktrees, activeWorktree, setActiveWorktree } = useActiveWorktree(activeProject)

  const currentProjectPath = orderedProjects.find(p => p.name === activeProject)?.path ?? ''

  // Attention routing: clicking an item (toast / OS notification / bell row)
  // switches to its project and attaches the session (if any).
  const openSession = useCallback((project: string, sessionName: string | undefined) => {
    setProjectName(project)
    if (sessionName) {
      setAttachIntent({ token: Date.now(), projectName: project, sessionName })
    }
  }, [])
  const handleNotificationClick = useCallback((item: AttentionItem) => {
    const s = item.subject
    openSession(s.project, s.kind === 'session' ? s.sessionName : s.sessionNames[0])
  }, [openSession])
  usePushNavigation(openSession)
  useEffect(() => { void syncPush() }, [])

  // The active-viewing target (visible + focused + attached session) whose
  // interrupts useAttention suppresses and auto-acks. Derived from the
  // workspace's visibility report (its attached + shown session).
  const activeTarget = useMemo(
    () => (visibilityReport?.attachedSession && visibilityReport.terminalVisible
      ? { project: visibilityReport.projectName, sessionName: visibilityReport.attachedSession }
      : null),
    [visibilityReport],
  )

  // Facet B — server-projected attention feed (bell sections, badges, interrupts).
  // Voice read-back speaks the freshly-surfaced batch when foreground (useSpeech
  // gates on enabled/supported, so this is a cheap no-op when off).
  const { supported: speechSupported, enabled: speechEnabled, setEnabled: setSpeechEnabled, speak } = useSpeech()
  const speakItems = useCallback(
    (items: AttentionItem[]) => speak(speechTextFor(items)),
    [speak],
  )
  const attention = useAttention(activeTarget, handleNotificationClick, speakItems)
  const { snapshot, ackSession, ackTask, clear, dismissNeedsYou, requestPermission } = attention

  const [bellOpen, setBellOpen] = useState(false)
  const notificationBellProps = {
    snapshot,
    onItemClick: handleNotificationClick,
    ackSession,
    ackTask,
    dismissNeedsYou,
    clear,
    requestPermission,
    voiceReadback: { supported: speechSupported, enabled: speechEnabled, setEnabled: setSpeechEnabled },
    open: bellOpen,
    onOpenChange: setBellOpen,
  }

  // Project-list "Mark All Read" (per project, from the sidebar menu). Same contract
  // as the bell-panel mark-all-read, scoped to one project: dismiss every surfaced
  // Needs-you (ACT) row by its own generation and ack every surfaced Ready (REVIEW)
  // row by its subject. Deliberately NOT an ack of the project — a project-scoped
  // projectReadAt advance could pre-suppress a delegated block that escalates later
  // (design r1 MAJOR-3) — and not recentClearedAt. REVIEW rows are still marked read
  // via the per-subject acks, so nothing regresses.
  const handleProjectMarkAllRead = useCallback((project: string) => {
    for (const item of snapshot.needsYou) {
      if (item.subject.project === project) dismissNeedsYou(item)
    }
    for (const item of snapshot.ready) {
      const s = item.subject
      if (s.project !== project) continue
      if (s.kind === 'session') ackSession(s.project, s.sessionName)
      else ackTask(s.project, s.taskId)
    }
  }, [snapshot.needsYou, snapshot.ready, dismissNeedsYou, ackSession, ackTask])

  // `proj::name` → the live row of the bell for each session that waits for the user.
  const sessionWaits = useMemo(() => {
    const waits = new Map<string, SessionWait>()
    const add = (items: AttentionItem[], kind: SessionWait['kind']) => {
      for (const { subject: s, tsMs } of items) if (s.kind === 'session') waits.set(`${s.project}::${s.sessionName}`, { kind, since: tsMs })
    }
    add(snapshot.ready, 'ready')
    add(snapshot.needsYou, 'needs-you')
    return waits
  }, [snapshot.ready, snapshot.needsYou])

  // Task chips for the active project's graph. The "blocked" chip lights ONLY from
  // a LIVE Needs-you `task_blocked` — a dismissed or resolved one falls to Recent
  // (muted past-tense) or is tombstoned, so reading `recent`/`ready` would wrongly
  // keep the chip lit. The "done" chip lights from a `task_done` that reached
  // Ready or Recent. Keyed by task id.
  const attentionTaskIds = useMemo(() => {
    const blocked = new Set<string>()
    const done = new Set<string>()
    const addDone = (item: AttentionItem) => {
      const s = item.subject
      if (s.kind === 'task' && s.project === activeProject && item.type === 'task_done') done.add(s.taskId)
    }
    for (const item of snapshot.needsYou) {
      const s = item.subject
      if (s.kind === 'task' && s.project === activeProject && item.type === 'task_blocked') blocked.add(s.taskId)
    }
    for (const item of snapshot.ready) addDone(item)
    for (const { project, taskId } of snapshot.recentDone) if (project === activeProject) done.add(taskId)
    return { blocked, done }
  }, [snapshot, activeProject])

  // Persist project selection
  useEffect(() => {
    if (activeProject) saveProject(activeProject) // Empty until the list is there.
  }, [activeProject])

  const handleProjectChange = useCallback((name: string) => {
    setProjectName(name)
  }, [])

  const handleAddProject = useCallback(() => {
    setShowAddDialog(true)
  }, [])

  const handleOpenSchedules = useCallback(() => {
    setShowSchedules(true)
  }, [])

  const handleProjectAdded = (name: string) => {
    setShowAddDialog(false)
    refreshProjects()
    setProjectName(name)
    setProjectOrder((currentOrder) => currentOrder.includes(name) ? currentOrder : [...currentOrder, name])
  }

  const handleRemoveProject = useCallback(async (project: Project) => {
    setConfirmRemove(project)
  }, [])

  const doRemoveProject = useCallback(async () => {
    const project = confirmRemove
    if (!project) return
    try {
      await removeProject(project.name)
      refreshProjects()
      setProjectOrder(prev => prev.filter(n => n !== project.name))
      if (activeProject === project.name) {
        const idx = orderedProjects.findIndex(p => p.name === project.name)
        const neighbor = orderedProjects[idx + 1] ?? orderedProjects[idx - 1]
        setProjectName(neighbor?.name ?? '')
      }
    } catch (err) {
      toastFailure(`remove ${project.name}`, err)
    }
  }, [confirmRemove, orderedProjects, activeProject, refreshProjects])

  const handleProjectReorder = useCallback(async (fromName: string, toName: string) => {
    const currentOrder = projectOrder.length > 0 ? projectOrder : orderedProjects.map((project) => project.name)
    if (fromName === toName) return
    const fromIndex = currentOrder.indexOf(fromName)
    const toIndex = currentOrder.indexOf(toName)
    if (fromIndex === -1 || toIndex === -1) return

    const nextOrder = moveItem(currentOrder, fromIndex, toIndex)
    setProjectOrder(nextOrder)
    try {
      await reorderProjects(nextOrder)
      refreshProjects()
    } catch (err) {
      setProjectOrder(projects?.map((project) => project.name) ?? [])
      toastFailure('reorder the projects', err)
    }
  }, [orderedProjects, projectOrder, projects, refreshProjects])

  // Cmd+1-9 switches sidebar project list (no 'all' entry)
  useEffect(() => {
    const projectNames = orderedProjects.map(p => p.name)
    const handler = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (!/^[1-9]$/.test(event.key)) return

      const index = Number(event.key) - 1
      const targetProject = projectNames[index]
      if (!targetProject) return

      event.preventDefault()
      handleProjectChange(targetProject)
    }

    document.addEventListener('keydown', handler, true)
    return () => document.removeEventListener('keydown', handler, true)
  }, [handleProjectChange, orderedProjects])

  return (
    <div className="flex flex-col h-full bg-[var(--sol-bg)]">
      {!isMobile && (
        <div className="flex h-10 shrink-0 items-center gap-3 px-3" style={{ color: 'var(--sol-text-dim)' }}>
          <span className="min-w-0 truncate text-ui-lg font-semibold">{activeProject || 'YACO'}</span>
          <NextUp waiting={snapshot.needsYou} viewed={activeTarget} onOpen={handleNotificationClick} />
          <span className="relative flex shrink-0 items-center gap-2">
            <UsageQuotaRail state={usage} />
            <span ref={setVoiceSlot} className="flex items-center" />
            <NotificationBell {...notificationBellProps} />
            <ChannelsHeaderButton />
            <SkinPicker />
            <span className="theme-toggle inline-flex rounded border border-[var(--sol-border)] p-0.5 cursor-pointer" onClick={toggleTheme} title="Toggle theme" role="button" aria-label="Toggle theme">
              <span className="icon-sun rounded px-1.5 py-0.5 leading-none transition-colors flex items-center justify-center"><Sun size={14} strokeWidth={2.5} /></span>
              <span className="icon-moon rounded px-1.5 py-0.5 leading-none transition-colors flex items-center justify-center"><Moon size={14} strokeWidth={2.5} /></span>
            </span>
            <Clock onPulse={handlePulse} />
          </span>
        </div>
      )}
      <main className="flex-1 overflow-hidden">
        {activeProject && (
          <Workspace
            key={activeProject}
            projectName={activeProject}
            projectPath={currentProjectPath}
            worktree={activeWorktree}
            worktrees={worktrees}
            activeWorktree={activeWorktree}
            onWorktreeSelect={setActiveWorktree}
            projects={orderedProjects}
            activeProject={activeProject}
            badgesByProject={snapshot.badgesByProject}
            badgesBySession={snapshot.badgesBySession}
            sessionWaits={sessionWaits}
            attentionTaskIds={attentionTaskIds}
            projectSessionCounts={sessionCounts ?? NO_COUNTS}
            onProjectSelect={handleProjectChange}
            onProjectReorder={handleProjectReorder}
            onProjectRemove={handleRemoveProject}
            onAddProject={handleAddProject}
            onOpenSchedules={handleOpenSchedules}
            onMarkAllRead={handleProjectMarkAllRead}
            ackSession={ackSession}
            onVisibilityReport={setVisibilityReport}
            attachIntent={attachIntent}
            clearAttachIntent={() => setAttachIntent(null)}
            notificationBell={<NotificationBell {...notificationBellProps} size={14} />}
            usageIndicator={<MobileUsageIndicator state={usage} />}
            voice={voice}
            voiceSlot={voiceSlot}
          />
        )}
        {!activeProject && (
          <div className="flex items-center justify-center h-full text-ui-lg" style={{ color: 'var(--sol-muted)' }}>
            {projects && (
              <button onClick={handleAddProject} className="px-4 py-2 rounded-md bg-[var(--sol-blue)]/10 hover:bg-[var(--sol-blue)]/20 text-[var(--sol-blue)] cursor-pointer">
                Add a project to get started
              </button>
            )}
            {!projects && projectsError && (
              <p role="status" style={{ color: 'var(--sol-text)' }}>Cannot load the projects. Trying again…</p>
            )}
          </div>
        )}
      </main>

      {showAddDialog && (
        <AddProjectDialog
          onAdded={handleProjectAdded}
          onClose={() => setShowAddDialog(false)}
        />
      )}

      {showSchedules && (
        <SchedulesDialog
          projects={orderedProjects}
          activeProject={activeProject}
          onOpenSession={(project, session) => { setShowSchedules(false); openSession(project, session) }}
          onClose={() => setShowSchedules(false)}
        />
      )}

      {confirmRemove && (
        <ConfirmDialog
          title={`Remove '${confirmRemove.name}'?`}
          description="Files on disk are not affected."
          confirmLabel="Remove"
          danger
          onConfirm={doRemoveProject}
          onClose={() => setConfirmRemove(null)}
        />
      )}

      {pulseType !== 'none' && (
        <div
          data-rhythm-pulse
          className="fixed inset-0 pointer-events-none z-50"
          style={{
            background: 'radial-gradient(ellipse at center, transparent 40%, color-mix(in srgb, var(--sol-yellow) 50%, transparent) 100%)',
            opacity: pulseType === 'light' ? 0.35 : 0.7,
            animation: `rhythm-pulse ${pulseType === 'light' ? '3s' : '4s'} ease-in-out forwards`,
          }}
        />
      )}

      <Toaster
        // The bottom of a phone has the chat composer and the newest messages, the top has the open bell.
        position={!isMobile ? 'bottom-right' : bellOpen ? 'bottom-left' : 'top-center'}
        offset={isMobile ? MOBILE_TOAST_OFFSET : 4}
        mobileOffset={MOBILE_TOAST_OFFSET}
        // As wide as the session list: on a desktop the composer and its Send button stay free.
        style={{ fontFamily: 'var(--font-ui)', ...(!isMobile && { '--width': '272px' }) } as React.CSSProperties}
        toastOptions={{
          style: {
            background: 'var(--sol-editor-bg)',
            color: 'var(--sol-text)',
            border: '1px solid var(--sol-border)',
            borderRadius: 'calc(8px * var(--round))',
            fontSize: 'var(--text-ui-md)',
            cursor: 'pointer',
          },
        }}
      />
    </div>
  )
}

export default App
