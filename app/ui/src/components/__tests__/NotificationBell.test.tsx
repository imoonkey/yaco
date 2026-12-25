// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState, type ComponentProps } from 'react'
import { NotificationBell as ControlledBell } from '../NotificationBell'
import type { AttentionItem, AttentionSnapshot } from '../../hooks/useAttention'

/** The bell with the open state that the app has. */
function NotificationBell(props: Omit<ComponentProps<typeof ControlledBell>, 'open' | 'onOpenChange'>) {
  const [open, setOpen] = useState(false)
  return <ControlledBell {...props} open={open} onOpenChange={setOpen} />
}

const feedUrls: string[] = []
let recentRows: AttentionItem[] | null = []
/** The feed route; `null` rows are a server error. */
function serveRecent(rows: AttentionItem[] | null) { recentRows = rows }

beforeEach(() => {
  feedUrls.length = 0
  serveRecent([])
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    feedUrls.push(url)
    return recentRows
      ? { ok: true, status: 200, json: async () => ({ needsYou: [], ready: [], recent: recentRows }) }
      : { ok: false, status: 500, json: async () => ({ error: 'no feed' }) }
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function sessionItem(over: Partial<AttentionItem> & { project: string; sessionName: string }): AttentionItem {
  const { project, sessionName, ...rest } = over
  return {
    generation: `${project}::${sessionName}:0`,
    type: 'session_blocked',
    tier: 'action',
    group: 'needs-you',
    subject: { kind: 'session', project, sessionName },
    title: 'needs approval',
    message: '',
    tsMs: Date.now(),
    count: 1,
    interrupt: false,
    ...rest,
  }
}

function taskItem(over: Partial<AttentionItem> & { project: string; taskId: string }): AttentionItem {
  const { project, taskId, ...rest } = over
  return {
    generation: `${project}::${taskId}:0`,
    type: 'task_done',
    tier: 'handoff',
    group: 'ready',
    subject: { kind: 'task', project, taskId, sessionNames: [] },
    title: 'task done',
    message: '',
    tsMs: Date.now(),
    count: 1,
    interrupt: false,
    ...rest,
  }
}

function makeSnapshot(over: Partial<AttentionSnapshot> = {}): AttentionSnapshot {
  return {
    needsYou: [],
    withParent: [],
    ready: [],
    recentDone: [],
    badgesByProject: {},
    badgesBySession: {},
    global: { count: 0, color: null },
    ...over,
  }
}

function makeProps(snapshot: AttentionSnapshot) {
  return {
    snapshot,
    onItemClick: vi.fn(),
    onWriteAnswer: vi.fn(),
    ackSession: vi.fn(),
    ackTask: vi.fn(),
    dismissNeedsYou: vi.fn(),
    clear: vi.fn(),
    requestPermission: vi.fn(),
    voiceReadback: { supported: false, enabled: false, setEnabled: vi.fn() },
  }
}

describe('NotificationBell', () => {
  beforeEach(() => { vi.restoreAllMocks() })

  it('shows the global badge count + does NOT request permission on mount', () => {
    const requestPermission = vi.fn()
    render(
      <NotificationBell
        {...makeProps(makeSnapshot({ global: { count: 4, color: 'red' } }))}
        requestPermission={requestPermission}
      />,
    )
    expect(screen.getByText('4')).toBeTruthy()
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('requests OS permission on the first bell interaction (user gesture)', () => {
    const props = makeProps(makeSnapshot())
    render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(props.requestPermission).toHaveBeenCalledTimes(1)
  })

  it('is closed after a change of project that unmounts it before the panel has closed', () => {
    const props = makeProps(makeSnapshot())
    function App({ project }: { project: string }) {
      const [open, setOpen] = useState(false)
      return <ControlledBell key={project} {...props} open={open} onOpenChange={setOpen} />
    }
    const { rerender } = render(<App project="a" />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(screen.getByText('Notifications')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    rerender(<App project="b" />)
    expect(screen.queryByText('Notifications')).toBeNull()
  })

  it('renders the two live sections from the snapshot and Recent from the feed', async () => {
    const snapshot = makeSnapshot({
      needsYou: [sessionItem({ project: 'p', sessionName: 'crashy', type: 'session_crashed', tier: 'critical', title: 'crashed' })],
      ready: [taskItem({ project: 'p', taskId: 'T1' })],
    })
    serveRecent([sessionItem({ project: 'p', sessionName: 'old', group: 'recent', tier: 'fyi', title: 'went idle' })])
    render(<NotificationBell {...makeProps(snapshot)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(screen.getByText('Needs you')).toBeTruthy()
    expect(screen.getByText('Your turn')).toBeTruthy()
    expect(await screen.findByText('Recent')).toBeTruthy()
    expect(screen.getByText('old')).toBeTruthy()
  })

  it('reads Recent when the bell opens and again after each snapshot, never while closed', async () => {
    const props = makeProps(makeSnapshot())
    const { rerender } = render(<NotificationBell {...props} />)
    rerender(<NotificationBell {...props} snapshot={makeSnapshot()} />)
    expect(feedUrls).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(screen.queryByText('Nothing needs you')).toBeNull() // Recent is not known yet
    expect(await screen.findByText('Nothing needs you')).toBeTruthy()
    expect(feedUrls).toEqual(['/api/attention/feed?limit=50'])

    serveRecent([sessionItem({ project: 'p', sessionName: 'late', group: 'recent', tier: 'fyi' })])
    rerender(<NotificationBell {...props} snapshot={makeSnapshot()} />)
    expect(await screen.findByText('late')).toBeTruthy()
    expect(feedUrls).toHaveLength(2)
  })

  it('says so when a later read of Recent fails, and tries again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const props = makeProps(makeSnapshot())
      serveRecent([sessionItem({ project: 'p', sessionName: 'old', group: 'recent', tier: 'fyi' })])
      const { rerender } = render(<NotificationBell {...props} />)
      fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
      expect(await screen.findByText('old')).toBeTruthy()

      serveRecent(null)
      rerender(<NotificationBell {...props} snapshot={makeSnapshot()} />)
      expect(await screen.findByText('Recent notifications did not load')).toBeTruthy()
      serveRecent([])
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await screen.findByText('Nothing needs you')).toBeTruthy()
      expect(screen.queryByText('Recent notifications did not load')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not say "Nothing needs you" while the last live row moves to Recent', async () => {
    const props = makeProps(makeSnapshot({ ready: [taskItem({ project: 'p', taskId: 'T1' })] }))
    const { rerender } = render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    await waitFor(() => expect(screen.queryByText('Loading recent notifications…')).toBeNull())

    serveRecent([taskItem({ project: 'p', taskId: 'T1', group: 'recent' })])
    rerender(<NotificationBell {...props} snapshot={makeSnapshot()} />)
    expect(screen.queryByText('Nothing needs you')).toBeNull()
    expect(await screen.findByText('Recent')).toBeTruthy()
  })

  it('says so when Recent does not load, and the live sections stay', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    serveRecent(null)
    render(<NotificationBell {...makeProps(makeSnapshot({ ready: [taskItem({ project: 'p', taskId: 'T1' })] }))} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(await screen.findByText('Recent notifications did not load')).toBeTruthy()
    expect(screen.getByText('T1')).toBeTruthy()
  })

  it('renders identity on the scan line and the notice as state-led content', () => {
    const snapshot = makeSnapshot({
      needsYou: [sessionItem({ project: 'demo', sessionName: 'worker', title: 'Has a question', message: 'Ship v1 or wait for review?' })],
      global: { count: 1, color: 'orange' },
    })
    render(<NotificationBell {...makeProps(snapshot)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    // Identity (session name) anchors the scan line; project is faint meta.
    expect(screen.getByText('worker')).toBeTruthy()
    expect(screen.getByText('demo')).toBeTruthy()
    // The state label leads the content line; the captured notice follows on its
    // own room — no longer crammed behind `project / session` on one truncating line.
    expect(screen.getByText('Has a question')).toBeTruthy()
    const content = screen.getByText((_t, el) => el?.textContent === 'Has a question Ship v1 or wait for review?')
    expect(content).toBeTruthy()
  })

  it('clicking a Ready item acks it and routes via onItemClick', () => {
    const item = taskItem({ project: 'p', taskId: 'T7' })
    const props = makeProps(makeSnapshot({ ready: [item] }))
    render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    // A task row's state label is the bare verb ('Done'), not the id-bearing title.
    fireEvent.click(screen.getByText('Done'))
    expect(props.ackTask).toHaveBeenCalledWith('p', 'T7')
    expect(props.onItemClick).toHaveBeenCalledWith(item)
  })

  it("clicking a Needs-you row's ✕ dismisses that generation without navigating; the row body still routes", () => {
    const item = sessionItem({ project: 'p', sessionName: 'blocky', title: 'needs approval' })
    const props = makeProps(makeSnapshot({ needsYou: [item], global: { count: 1, color: 'orange' } }))
    render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))

    // The ✕ tombstones THIS generation and stops propagation, so it must not
    // also navigate the row it sits in.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(props.dismissNeedsYou).toHaveBeenCalledWith(item)
    expect(props.onItemClick).not.toHaveBeenCalled()

    // The row BODY still routes — and an ACT row never acks (dismiss is the only
    // way it leaves the badge; the condition itself self-resolves in live status).
    fireEvent.click(screen.getByText('needs approval'))
    expect(props.onItemClick).toHaveBeenCalledWith(item)
    expect(props.ackSession).not.toHaveBeenCalled()
    expect(props.ackTask).not.toHaveBeenCalled()
  })

  it('Clear calls clear() once per distinct project in Recent', async () => {
    const props = makeProps(makeSnapshot())
    serveRecent([
      sessionItem({ project: 'p1', sessionName: 'a', group: 'recent', tier: 'fyi', title: 'idle a' }),
      sessionItem({ project: 'p1', sessionName: 'b', group: 'recent', tier: 'fyi', title: 'idle b' }),
      sessionItem({ project: 'p2', sessionName: 'c', group: 'recent', tier: 'fyi', title: 'idle c' }),
    ])
    render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    fireEvent.click(await screen.findByText('Clear'))
    expect(props.clear).toHaveBeenCalledTimes(2)
    expect(props.clear).toHaveBeenCalledWith('p1')
    expect(props.clear).toHaveBeenCalledWith('p2')
  })

  it('Mark all read is present in a Needs-you-only snapshot (Ready empty)', () => {
    // The capstone of the clearable-ACT axiom: the badge must be drivable to zero
    // even when nothing is Ready, so Mark-all-read surfaces on the Needs-you section.
    const props = makeProps(makeSnapshot({
      needsYou: [sessionItem({ project: 'p', sessionName: 'blocky', title: 'needs approval' })],
      global: { count: 1, color: 'orange' },
    }))
    render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(screen.getByText('Mark all read')).toBeTruthy()
  })

  it('Mark all read is absent when only questions of agents are there, which it leaves open', () => {
    const question = { ...sessionItem({ project: 'p', sessionName: 'asks', title: 'Which one?' }), ask: { options: [{ label: 'A' }], otherwise: 'B', reply: '' } }
    render(<NotificationBell {...makeProps(makeSnapshot({ needsYou: [question], global: { count: 1, color: 'orange' } }))} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(screen.queryByText('Mark all read')).toBeNull()
  })

  it('Mark all read dismisses every Needs-you row by generation and acks each Ready row by subject', () => {
    const blockedSession = sessionItem({ project: 'p1', sessionName: 'blocky', title: 'needs approval' })
    const blockedTask = taskItem({ project: 'p2', taskId: 'T9', type: 'task_blocked', tier: 'action', group: 'needs-you', title: 'task blocked' })
    const readyIdle = sessionItem({ project: 'p1', sessionName: 'idle1', group: 'ready', type: 'session_idle', tier: 'handoff', title: 'your turn' })
    const readyDone = taskItem({ project: 'p3', taskId: 'T1', title: 'task done' })
    const props = makeProps(makeSnapshot({
      needsYou: [blockedSession, blockedTask],
      ready: [readyIdle, readyDone],
      global: { count: 4, color: 'orange' },
    }))
    render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    fireEvent.click(screen.getByText('Mark all read'))

    // Every surfaced Needs-you (ACT) row is dismissed by ITS OWN generation.
    expect(props.dismissNeedsYou).toHaveBeenCalledTimes(2)
    expect(props.dismissNeedsYou).toHaveBeenCalledWith(blockedSession)
    expect(props.dismissNeedsYou).toHaveBeenCalledWith(blockedTask)
    // Every Ready (REVIEW) row is acked by its own subject — session vs task scope.
    expect(props.ackSession).toHaveBeenCalledWith('p1', 'idle1')
    expect(props.ackTask).toHaveBeenCalledWith('p3', 'T1')
  })

  it('a task block and its bound blocked session render as two independent rows, each ✕ dismissing its own generation (no fold)', () => {
    // The pair is genuinely bound — the task lists the blocked worker in
    // sessionNames — yet the panel renders TWO rows, not one folded row.
    const blockedTask = taskItem({
      project: 'p', taskId: 'uxr',
      type: 'task_blocked', tier: 'action', group: 'needs-you', title: 'task blocked',
      generation: 'task_blocked:p::uxr:T1',
      subject: { kind: 'task', project: 'p', taskId: 'uxr', sessionNames: ['worker'] },
    })
    const blockedSession = sessionItem({
      project: 'p', sessionName: 'worker', title: 'needs approval',
      generation: 'session_blocked:p::worker:T1',
    })
    const props = makeProps(makeSnapshot({ needsYou: [blockedTask, blockedSession] }))
    render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))

    // Two distinct rows, each with its own dismiss control (no fold to one count).
    // The task row's state label is the bare verb ('Blocked'), the session keeps its
    // own state phrase ('needs approval').
    expect(screen.getByText('Blocked')).toBeTruthy()
    expect(screen.getByText('needs approval')).toBeTruthy()
    const dismissButtons = screen.getAllByRole('button', { name: 'Dismiss' })
    expect(dismissButtons).toHaveLength(2)

    // Each ✕ dismisses ITS OWN generation — the task and worker clear independently.
    fireEvent.click(dismissButtons[0])
    expect(props.dismissNeedsYou).toHaveBeenNthCalledWith(1, expect.objectContaining({ generation: 'task_blocked:p::uxr:T1' }))
    fireEvent.click(dismissButtons[1])
    expect(props.dismissNeedsYou).toHaveBeenNthCalledWith(2, expect.objectContaining({ generation: 'session_blocked:p::worker:T1' }))
    expect(props.dismissNeedsYou).toHaveBeenCalledTimes(2)
  })

  it('shows the empty state when the snapshot has no items', async () => {    render(<NotificationBell {...makeProps(makeSnapshot())} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    expect(await screen.findByText('Nothing needs you')).toBeTruthy()
    // No Clear when there is nothing recent.
    expect(screen.queryByText('Clear')).toBeNull()
  })

  it('one row continues all sessions that a usage limit stopped', async () => {
    const sessions = [{ project: 'p', name: 'one' }, { project: 'q', name: 'two' }]
    const props = makeProps(makeSnapshot({
      needsYou: [{ ...sessionItem({ project: 'p', sessionName: '' }), type: 'session_limit', title: 'Usage limit', message: 'resets 4pm', subject: { kind: 'sessions', project: 'p', sessions } }],
    }))
    render(<NotificationBell {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    fireEvent.click(screen.getByText('2 sessions stopped'))
    expect(props.onItemClick).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Continue all' }))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/sessions/continue-stopped', expect.objectContaining({ method: 'POST', body: JSON.stringify({ sessions: ['one', 'two'] }) })))
    expect(await screen.findByRole('button', { name: 'Continue all' })).toBeTruthy()
  })

  it('toggles voice read-back from the speaker button beside the bell', () => {
    const setEnabled = vi.fn()
    const props = {
      ...makeProps(makeSnapshot()),
      voiceReadback: { supported: true, enabled: false, setEnabled },
    }
    render(<NotificationBell {...props} />)
    // Visible without opening the bell — a glanceable top-bar control.
    fireEvent.click(screen.getByRole('button', { name: 'Read notifications aloud' }))
    expect(setEnabled).toHaveBeenCalledWith(true)
  })

  it('hides the read-aloud toggle when speechSynthesis is unsupported', () => {
    render(<NotificationBell {...makeProps(makeSnapshot())} />) // makeProps → supported:false
    expect(screen.queryByRole('button', { name: /read.*aloud/i })).toBeNull()
  })
})
