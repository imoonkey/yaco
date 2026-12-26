import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  sessions: [] as object[],
  received: [] as string[],
  appendedTaskIds: [] as string[],
  taskReads: 0,
  pinReads: 0,
  projects: [{ name: 'yaco', path: '/repo/yaco' }],
  registryFails: false,
  storeFails: false,
  askFails: false,
  dismissed: new Set<string>(),
  eventReads: [] as Promise<void>[],
  tasks: {
    'active-done': {
      parent: null,
      depends: [],
      state: 'done',
      workset: 'active',
      title: 'Active done task',
      stateEnteredAt: '2026-08-17T12:00:00.000Z',
    },
    'archived-v0.1': {
      parent: null,
      depends: [],
      state: 'done',
      workset: 'archive',
      title: 'Archived task',
      stateEnteredAt: '2026-08-17T12:00:00.000Z',
    },
  },
}))

vi.mock('yaco-cli/core/agent', async (original) => ({ ...await original<typeof import('yaco-cli/core/agent')>(), readAsks: async (_id: undefined, onSkip: (path: string, reason: string) => void) => { if (state.askFails) onSkip('/asks/a.json', 'EIO'); return [] } }))
vi.mock('yaco-cli/core/agent/summaries', () => ({ readSessionSummaries: async (targets: { handle: string }[]) => ({ ok: true, value: targets.map(({ handle }) => ({ handle, label: `Task of ${handle}` })) }) }))
vi.mock('../constants', () => ({ PENDING_SESSION_ID: 'pending' }))

vi.mock('yaco-cli/core/paths', () => ({
  TASKS_DIR: '.yaco/plan/tasks',
}))

vi.mock('yaco-cli/core/task', () => ({
  loadTaskStore: async () => {
    state.taskReads++
    if (state.storeFails) throw new Error('conflict marker')
    return { tasks: state.tasks }
  },
}))

vi.mock('../projects', () => ({
  loadProjects: async () => {
    if (state.registryFails) throw new Error('broken registry')
    return state.projects
  },
}))

vi.mock('../agent', () => ({ askParentSession: async () => false, readAllSessionsFromStateFiles: async () => state.sessions }))
vi.mock('../notify', () => ({ broadcastAttention: () => state.received.push('pages') }))
vi.mock('../web-push', () => ({ deliverPush: vi.fn() }))
vi.mock('../web-push/queue', () => ({
  PushQueue: class {
    onSnapshot() { state.received.push('push queue') }
    stop() {}
  },
}))
vi.mock('../ui-state', () => ({
  getAllPinnedSessions: async () => {
    state.pinReads++
    return new Map([['yaco', ['w']], ['b', ['x']]])
  },
  getUnreadWatermarks: async () => ({ projectReadAt: {}, sessionReadAt: {} }),
  getDismissedActGenerations: async () => new Set(state.dismissed),
  addDismissedActGeneration: vi.fn(),
  removeDismissedActGenerations: async (dead: Set<string>) => { for (const id of dead) state.dismissed.delete(id) },
}))
vi.mock('../eventsLog', () => ({
  readEvents: async () => {
    await state.eventReads.shift()
    return []
  },
  appendEvent: async (_projectId: string, event: { taskId?: string }) => {
    if (event.taskId) state.appendedTaskIds.push(event.taskId)
    return event
  },
}))

const { startAttentionEngine, stopAttentionEngine, currentAttentionSnapshot, notifyAttentionPinChange, notifyAttentionTaskChange, notifyAttentionWatermarkChange } = await import('../attention-runtime')

describe('attention runtime task loading', () => {
  afterEach(() => {
    stopAttentionEngine()
    state.appendedTaskIds.length = 0
    state.received.length = 0
  })

  it('does not generate live attention edges for archived tasks', async () => {
    await startAttentionEngine()

    expect(state.appendedTaskIds).toEqual(['active-done'])
  })
  it('reads the pins of all projects one time in a pass', async () => {
    const at = new Date().toISOString()
    const one = state.projects
    state.projects = ['yaco', 'b', 'c'].map((name) => ({ name, path: `/repo/${name}` }))
    state.sessions = [{ project: 'b', name: 'x', status: 'blocked', blockReason: 'permission', statusEnteredAt: at, spawnedBy: 'agent', parentSession: 'p' },
      { project: 'b', name: 'p', status: 'processing', statusEnteredAt: at }]
    state.pinReads = 0
    try {
      // The pin of `x` makes it the block of the user, although its parent works.
      expect((await currentAttentionSnapshot()).needsYou).toMatchObject([{ subject: { sessionName: 'x' } }])
      expect(state.pinReads).toBe(1)
    } finally {
      state.projects = one
      state.sessions = []
    }
  })

  it('a session with a made name brings its task, one with a given name does not', async () => {
    const row = { project: 'yaco', provider: 'claude', status: 'blocked', blockReason: 'permission', statusEnteredAt: '2026-08-17T12:00:00.000Z' }
    state.sessions = [{ ...row, name: 'a', sessionId: 'id-a', isNameMade: true }, { ...row, name: 'b', sessionId: 'id-b' }]
    try {
      const { needsYou } = await currentAttentionSnapshot()
      expect(needsYou.map(({ subject }) => subject)).toEqual([
        { kind: 'session', project: 'yaco', sessionName: 'a', task: 'Task of a' }, { kind: 'session', project: 'yaco', sessionName: 'b' },
      ])
    } finally {
      state.sessions = []
    }
  })

  it('a session with an open question waits for the user, although it works', async () => {
    const at = '2026-08-17T12:00:05.000Z'
    const busy = { project: 'yaco', name: 'a', status: 'processing', statusEnteredAt: '2026-08-17T12:00:00.000Z' }
    state.sessions = [busy, { ...busy, name: 'b', question: { text: 'Which fruit?', at } }]
    try {
      expect((await currentAttentionSnapshot()).needsYou).toMatchObject([
        { type: 'session_blocked', title: 'Has a question', message: 'Which fruit?', generation: `session_blocked:yaco::b:${at}` },
      ])
      state.sessions = [{ ...busy, status: 'blocked', blockReason: 'permission', question: { text: 'Which fruit?', at } }]
      expect(await currentAttentionSnapshot()).toMatchObject({
        needsYou: [{ title: 'Needs approval', generation: `session_blocked:yaco::a:${busy.statusEnteredAt}` }],
        hidden: [`session_blocked:yaco::a:${at}`],
      })
    } finally { state.sessions = [] }
  })
  it.each([['an ack', notifyAttentionWatermarkChange], ['a pin', notifyAttentionPinChange]])('pushes the snapshot of %s also before the engine runs', async (_, notify) => {
    notify()
    await vi.waitFor(() => expect(state.received).toEqual(['pages']))
  })
  it('sends only the snapshot of the newest change before the engine runs', async () => {
    let endFirst = () => {}
    state.eventReads = [new Promise<void>((resolve) => { endFirst = resolve })]
    notifyAttentionWatermarkChange()
    await vi.waitFor(() => expect(state.eventReads).toEqual([]))
    notifyAttentionPinChange()
    await vi.waitFor(() => expect(state.received).toEqual(['pages']))
    endFirst()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(state.received).toEqual(['pages'])
  })
  it('reads the tasks once for passes in a row, and again after a signal or 30 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const reads = async () => {
        state.taskReads = 0
        await Promise.all([currentAttentionSnapshot(), currentAttentionSnapshot()])
        await currentAttentionSnapshot()
        return state.taskReads
      }
      expect(await reads()).toBe(1)
      expect(await reads()).toBe(0)
      notifyAttentionTaskChange()
      expect(await reads()).toBe(1)
      vi.advanceTimersByTime(29_999)
      expect(await reads()).toBe(0)
      vi.advanceTimersByTime(1)
      expect(await reads()).toBe(1)
    } finally { vi.useRealTimers() }
  })
  it('records a task that changes right after a signal, when the watcher drops its own', async () => {
    const task = state.tasks['active-done']
    task.state = 'ready'
    await startAttentionEngine()
    vi.useFakeTimers()
    try {
      await currentAttentionSnapshot()
      notifyAttentionTaskChange()
      await vi.advanceTimersByTimeAsync(40)
      expect(state.appendedTaskIds).toEqual([])
      task.state = 'done'
      await vi.advanceTimersByTimeAsync(100)
      expect(state.appendedTaskIds).toEqual(['active-done'])
    } finally {
      task.state = 'done'
      vi.useRealTimers()
    }
  })
  it('gives the changed tasks to the pass of the signal', async () => {
    const task = state.tasks['active-done']
    task.state = 'ready'
    await startAttentionEngine()
    vi.useFakeTimers()
    try {
      task.state = 'done'
      notifyAttentionTaskChange()
      await vi.advanceTimersByTimeAsync(0)
      expect(state.appendedTaskIds).toEqual(['active-done'])
    } finally { vi.useRealTimers() }
  })
  it('keeps the tasks of a store that it cannot read for a time, and what the user dismissed', async () => {
    const task = state.tasks['active-done']
    task.state = 'blocked'
    const generation = `task_blocked:yaco::active-done:${task.stateEnteredAt}`
    state.dismissed.add(generation)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await startAttentionEngine()
      state.storeFails = true
      notifyAttentionTaskChange()
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('yaco'), expect.any(Error)))
      await currentAttentionSnapshot()
      await new Promise(resolve => setTimeout(resolve, 150)) // The second read of a signal.
      expect(state.dismissed).toEqual(new Set([generation]))
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      task.state = 'done'
      state.storeFails = false
      state.dismissed.clear()
      warn.mockRestore()
      stopAttentionEngine()
    }
  })
  it('keeps what the user dismissed when the store cannot be read at the start', async () => {
    state.storeFails = true
    const generations = ['task_blocked:yaco::t:x', 'task_blocked:gone::t:x', 'session_blocked:yaco::t:x']
    for (const generation of generations) state.dismissed.add(generation)
    notifyAttentionTaskChange()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await startAttentionEngine()
      expect([...state.dismissed]).toEqual([generations[0]])
    } finally {
      state.storeFails = false
      state.dismissed.clear()
      warn.mockRestore()
      stopAttentionEngine()
    }
  })
  it('says only once that it cannot read a question', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    state.askFails = true
    try {
      await currentAttentionSnapshot()
      await currentAttentionSnapshot()
      expect(warn.mock.calls).toEqual([['[attention] skipped the question /asks/a.json: EIO']])
    } finally {
      state.askFails = false
      warn.mockRestore()
    }
  })

  it('reads again at once after a read that failed', async () => {
    notifyAttentionTaskChange()
    state.registryFails = true
    await expect(currentAttentionSnapshot()).rejects.toThrow('broken registry')
    state.registryFails = false
    await expect(currentAttentionSnapshot()).resolves.toBeDefined()
  })
  it('gives a snapshot to the push queue before the pages, so that their reports find the item', async () => {
    await startAttentionEngine()

    expect(state.received).toEqual(['push queue', 'pages'])
  })
})
