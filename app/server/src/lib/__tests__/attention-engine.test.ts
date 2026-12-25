import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { AttentionEngine, ASK_PARENT_MS, MIN_PROCESSING_MS, EDGE_DEBOUNCE_MS, FINISHED_HOLD_MS, RETRY_MS, SAFETY_TICK_MS } from '../attention-engine'
import type { AttentionEngineDeps } from '../attention-engine'
import type { AttentionSnapshot, LiveSession, LiveTask, Watermarks } from '../attention-projection'
import type { YacoEvent, EventInput } from '../eventsLog'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A controllable harness: mutable snapshot inputs, an in-memory event log,
 *  a fake clock, and the last broadcast snapshot. */
function harness(initial?: { sessions?: LiveSession[]; tasks?: LiveTask[]; pins?: Record<string, Set<string>>; watermarks?: Watermarks; events?: YacoEvent[]; dismissedActGen?: string[] }) {
  const state = {
    sessions: initial?.sessions ?? [],
    tasks: initial?.tasks ?? [],
    pins: initial?.pins ?? {},
    watermarks: initial?.watermarks ?? ({ projectReadAt: {}, sessionReadAt: {} } as Watermarks),
    nowMs: 1_000_000,
    events: new Map<string, YacoEvent[]>(),
    appended: [] as { projectId: string; input: EventInput }[],
    dismissedActGen: new Set<string>(initial?.dismissedActGen ?? []),
    /** One-shot hook fired right AFTER readDismissedActGen snapshots the store, to
     *  model a concurrent /dismiss add landing between the engine's read and its
     *  locked remove. */
    onReadDismissed: undefined as (() => void) | undefined,
    lastSnapshot: null as AttentionSnapshot | null,
    broadcasts: 0,
    renamed: [] as [string, string][],
    renamedPins: [] as [string, Record<string, string>][],
    /** One-shot: make the next appendEvent throw, to exercise append-failure retry. */
    throwOnNextAppend: false,
    asked: [] as string[],
    interrupts: [] as string[],
    askParent: async (): Promise<boolean> => true,
  }
  for (const e of initial?.events ?? []) {
    const list = state.events.get(e.projectId) ?? []
    list.push(e)
    state.events.set(e.projectId, list)
  }

  const deps: AttentionEngineDeps = {
    readSessions: async () => state.sessions,
    readTasks: async () => state.tasks,
    readPins: async () => state.pins,
    readWatermarks: async () => state.watermarks,
    dismissActGen: async (generation) => { state.dismissedActGen.add(generation) },
    onRenamed: (from, to) => { state.renamed.push([from, to]) },
    renamePins: async (project, renames) => {
      state.renamedPins.push([project, Object.fromEntries(renames)])
      state.pins = { ...state.pins, [project]: new Set([...state.pins[project]!].map(name => renames.get(name) ?? name)) }
    },
    markSessionRead: async (key, readAt) => { state.watermarks = { ...state.watermarks, sessionReadAt: { ...state.watermarks.sessionReadAt, [key]: readAt } } },
    listProjects: async () => [...new Set([...state.events.keys(), ...state.sessions.map((s) => s.project), ...state.tasks.map((t) => t.project)])],
    readEvents: async (projectId) => state.events.get(projectId) ?? [],
    // Snapshot the CURRENT store (a copy, like a real fs read), then let the test
    // simulate a concurrent add landing right after the read.
    readDismissedActGen: async () => { const snap = new Set(state.dismissedActGen); state.onReadDismissed?.(); return snap },
    // Model the LOCKED remove: subtract `dead` from the CURRENT on-disk set (not a
    // stale snapshot), so a concurrently-added live id survives.
    removeDismissedActGen: async (dead) => { for (const g of dead) state.dismissedActGen.delete(g) },
    appendEvent: async (projectId, input) => {
      if (state.throwOnNextAppend) { state.throwOnNextAppend = false; throw new Error('append failed (test)') }
      const list = state.events.get(projectId) ?? []
      const existing = input.id ? list.find((e) => e.id === input.id) : undefined
      if (existing) return existing
      const event: YacoEvent = {
        id: input.id ?? `auto-${list.length}`,
        ts: input.ts ?? new Date(state.nowMs).toISOString(),
        kind: input.kind,
        projectId,
        ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
        ...(input.payload !== undefined ? { payload: input.payload } : {}),
      }
      list.push(event)
      state.events.set(projectId, list)
      state.appended.push({ projectId, input })
      return event
    },
    broadcast: (snap) => { state.lastSnapshot = snap; state.broadcasts += 1; state.interrupts.push(...snap.needsYou.filter((i) => i.interrupt).map((i) => i.title)) },
    now: () => state.nowMs,
    askParent: (name) => { state.asked.push(name); return state.askParent() },
  }

  const engine = new AttentionEngine(deps)
  return { state, engine }
}

function sess(p: Partial<LiveSession> & Pick<LiveSession, 'name' | 'status'>): LiveSession {
  return { project: 'proj', ...p }
}
function task(p: Partial<LiveTask> & Pick<LiveTask, 'id' | 'state'>): LiveTask {
  return { project: 'proj', agents: [], ...p }
}

const ISO = (ms: number) => new Date(ms).toISOString()

describe('a renamed session', () => {
  const turn = async (read: boolean) => {
    const h = harness({ sessions: [sess({ name: 'old', sessionId: 's1', status: 'processing', statusEnteredAt: ISO(900_000) })] })
    await h.engine.start()
    const idle = { sessionId: 's1', userAt: ISO(900_000), notice: 'Done', status: 'idle' as const, statusEnteredAt: ISO(990_000) }
    h.state.sessions = [sess({ name: 'old', ...idle })]
    await h.engine.recompute()
    expect(h.state.lastSnapshot?.ready).toMatchObject([{ subject: { sessionName: 'old' }, interrupt: true }])
    if (read) h.state.watermarks = { projectReadAt: {}, sessionReadAt: { 'proj::old': 995_000 } }
    // The new state file is there before the old one goes.
    h.state.sessions = [sess({ name: 'old', ...idle }), sess({ name: 'new', ...idle })]
    await h.engine.recompute()
    h.state.sessions = [sess({ name: 'new', ...idle })]
    await h.engine.recompute()
    return h
  }

  it('that waits for the user still does, and is no news', async () => {
    const { state, engine } = await turn(false)
    expect(state.lastSnapshot?.ready).toMatchObject([{ subject: { sessionName: 'new' }, interrupt: false }])
    engine.stop()
  })

  it('that the user has read stays read, also after a restart', async () => {
    const { state, engine } = await turn(true)
    expect(state.lastSnapshot?.ready).toEqual([])
    engine.stop()
    const after = harness({ sessions: state.sessions, watermarks: state.watermarks, events: [...state.events.values()].flat() })
    await after.engine.start()
    expect(after.state.lastSnapshot?.ready).toEqual([])
    after.engine.stop()
  })

  it('takes its pin, also when its status changes with the name, and a new one with the old name gets none', async () => {
    const other = sess({ name: 'other', createdAt: ISO(2), status: 'idle', statusEnteredAt: ISO(900_000) })
    const old = sess({ name: 'old', createdAt: ISO(1), status: 'processing', statusEnteredAt: ISO(900_000) })
    const { state, engine } = harness({ pins: { proj: new Set(['old', 'other']) }, sessions: [old, other] })
    await engine.start()
    const renamed = sess({ name: 'new', createdAt: ISO(1), status: 'idle', statusEnteredAt: ISO(990_000) })
    state.sessions = [old, renamed, other]
    await engine.recompute()
    expect(state.renamedPins, 'both state files are there for a moment').toEqual([])
    state.sessions = [sess({ name: 'old', createdAt: ISO(3), status: 'idle', statusEnteredAt: ISO(995_000) }), renamed, other]
    await engine.recompute()
    expect(state.renamedPins).toEqual([['proj', { old: 'new' }]])
    expect([...state.pins.proj!]).toEqual(['new', 'other'])
    state.pins = { proj: new Set(['old', 'new', 'other']) }
    await engine.recompute()
    expect(state.renamedPins, 'now "old" is the new session').toHaveLength(1)
    engine.stop()
  })

  it('takes a pin that is stored under an earlier name after the rename', async () => {
    const named = (name: string) => sess({ name, createdAt: ISO(1), status: 'idle', statusEnteredAt: ISO(900_000) })
    const { state, engine } = harness({ sessions: [named('a')] })
    await engine.start()
    for (const sessions of [[named('b')], [], [named('c')]]) {
      state.sessions = sessions
      await engine.recompute()
    }
    state.pins = { proj: new Set(['a']) }
    await engine.recompute()
    expect([...state.pins.proj!]).toEqual(['c'])
    engine.stop()
  })

  it('takes a pin of another project, where it is below its parent', async () => {
    const child = sess({ name: 'old', project: 'home', createdAt: ISO(1), status: 'idle', statusEnteredAt: ISO(900_000) })
    const { state, engine } = harness({ pins: { proj: new Set(['old']) }, sessions: [child] })
    await engine.start()
    state.sessions = [{ ...child, name: 'new' }]
    await engine.recompute()
    expect([...state.pins.proj!]).toEqual(['new'])
    engine.stop()
  })

  it('is known by its start: a new session that continues the conversation does not take the pin', async () => {
    const { state, engine } = harness({ pins: { proj: new Set(['a']) }, sessions: [sess({ name: 'a', createdAt: ISO(1), sessionId: 's1', status: 'idle', statusEnteredAt: ISO(900_000) })] })
    await engine.start()
    state.sessions = [sess({ name: 'b', createdAt: ISO(2), sessionId: 's1', status: 'idle', statusEnteredAt: ISO(990_000) })]
    await engine.recompute()
    expect([...state.pins.proj!]).toEqual(['a'])
    engine.stop()
  })

  it('that is blocked is still blocked, and is no news', async () => {
    const blocked = { sessionId: 's1', status: 'blocked' as const, blockReason: 'permission', statusEnteredAt: ISO(990_000) }
    const { state, engine } = harness({ sessions: [sess({ name: 'old', ...blocked })] })
    await engine.start()
    state.sessions = [sess({ name: 'new', ...blocked })]
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou).toMatchObject([{ subject: { sessionName: 'new' }, interrupt: false }])
    expect(state.renamed).toEqual([[`session_blocked:proj::old:${ISO(990_000)}`, `session_blocked:proj::new:${ISO(990_000)}`]])

    state.dismissedActGen.add(`session_blocked:proj::new:${ISO(990_000)}`)
    state.sessions = [sess({ name: 'newest', ...blocked })]
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou).toEqual([])
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou).toEqual([])
    engine.stop()
  })
})

// ── Edge detection for all 5 kinds ───────────────────────────────────────────

it('an ack during the first pass shows after it, without the safety tick', async () => {
  const enteredAt = new Date(900_000).toISOString()
  const { state, engine } = harness({ sessions: [{ project: 'p', name: 's', status: 'idle', statusEnteredAt: enteredAt, notice: 'Done.' }] })
  state.onReadDismissed = () => {
    state.onReadDismissed = undefined
    queueMicrotask(() => {
      state.watermarks = { projectReadAt: { p: state.nowMs }, sessionReadAt: {} }
      void engine.recompute()
    })
  }
  await engine.start()
  await vi.advanceTimersByTimeAsync(10)
  expect(state.lastSnapshot?.ready).toEqual([])
  engine.stop()
})

it('a start that fails is tried again by the next signal', async () => {
  const { state, engine } = harness({ sessions: [sess({ name: 'w', status: 'blocked', statusEnteredAt: ISO(900_000) })] })
  state.throwOnNextAppend = true
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  await engine.start()
  expect(log).toHaveBeenCalledOnce()
  log.mockRestore()
  await engine.recompute()
  expect(state.lastSnapshot?.needsYou).toMatchObject([{ subject: { sessionName: 'w' }, interrupt: false }])
  engine.stop()
})

it('a pass that fails is tried again soon, without a signal', async () => {
  const { state, engine } = harness()
  await engine.start()
  state.tasks = [task({ id: 't', state: 'blocked', stateEnteredAt: ISO(state.nowMs) })]
  state.throwOnNextAppend = true
  await expect(engine.recompute()).rejects.toThrow('append failed')
  await vi.advanceTimersByTimeAsync(RETRY_MS)
  expect(state.lastSnapshot?.needsYou).toHaveLength(1)
  engine.stop()
})

it('an error that stays gives one line in the log', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { state, engine } = harness()
  await engine.start()
  Object.defineProperty(state, 'tasks', { get: () => { throw new Error('disk (test)') } })
  await expect(engine.recompute()).rejects.toThrow('disk')
  for (let i = 0; i < 4; i++) {
    await engine.wake()
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    await Promise.all([engine.wake(), engine.wake()])
  }
  expect(log).toHaveBeenCalledOnce()
  log.mockRestore()
  engine.stop()
})

it('a trigger that comes during a failed pass still gets its pass', async () => {
  const { state, engine } = harness()
  await engine.start()
  state.tasks = [{ project: 'p', id: 't', state: 'blocked', stateEnteredAt: new Date(state.nowMs).toISOString(), agents: [], notice: 't' }]
  state.throwOnNextAppend = true
  const failed = engine.recompute()
  await engine.recompute()
  await failed
  expect(state.lastSnapshot?.needsYou).toHaveLength(1)
  expect(state.events.get('p')).toHaveLength(1)
  engine.stop()
})

describe('engine — change-driven edge detection', () => {
  it('crash edge appended immediately on transition into crashed', async () => {
    const { state, engine } = harness()
    await engine.start() // boot: empty
    state.sessions = [sess({ name: 'w', status: 'crashed', statusEnteredAt: ISO(state.nowMs), exitCode: 1 })]
    await engine.recompute()
    const ev = (state.events.get('proj') ?? []).find((e) => e.kind === 'session_crashed')
    expect(ev).toBeTruthy()
    expect(ev!.id).toBe(`session_crashed:proj::w:${ISO(state.nowMs)}`)
    expect(ev!.payload?.exitCode).toBe(1)
    expect(state.lastSnapshot?.needsYou).toHaveLength(1)
  })

  it('task_done + task_blocked edges appended immediately on state transition', async () => {
    const { state, engine } = harness()
    await engine.start()
    state.tasks = [task({ id: 'uxr', state: 'done', stateEnteredAt: ISO(state.nowMs), agents: ['a'] })]
    await engine.recompute()
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'task_done' && e.id === `task_done:proj::uxr:${ISO(state.nowMs)}`)).toBe(true)

    state.tasks = [task({ id: 'bl', state: 'blocked', stateEnteredAt: ISO(state.nowMs) })]
    await engine.recompute()
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'task_blocked')).toBe(true)
    expect(state.lastSnapshot?.needsYou.some((i) => i.type === 'task_blocked')).toBe(true)
  })

  it('blocked edge is held EDGE_DEBOUNCE_MS, then the wake timer appends it', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: ISO(t0), blockReason: 'permission' })]
    await engine.recompute()
    // Within the debounce window — not appended; a wake timer is armed.
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_blocked')).toBe(false)

    // Clock advances past the window; the real wake timer fires a recompute that appends.
    state.nowMs = t0 + EDGE_DEBOUNCE_MS + 50
    await vi.advanceTimersByTimeAsync(EDGE_DEBOUNCE_MS + 50)
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_blocked')).toBe(true)
  })

  it('blocked debounce is cancelled if the session leaves blocked before it fires (flicker)', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: ISO(t0) })]
    await engine.recompute()
    // Auto-allow before the window → processing clears the wake timer.
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(t0 + 1) })]
    await engine.recompute()

    // Even past the window the gate now reads processing → nothing appends.
    state.nowMs = t0 + EDGE_DEBOUNCE_MS + 50
    await vi.advanceTimersByTimeAsync(EDGE_DEBOUNCE_MS + 50)
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_blocked')).toBe(false)
  })

  it('a future-dated statusEnteredAt fails open (appends now, no wake loop)', async () => {
    const { state, engine } = harness()
    await engine.start()
    // 60s in the future — you can't enter a status in the future; treat as anomalous.
    const future = ISO(state.nowMs + 60_000)
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: future, blockReason: 'permission' })]
    await engine.recompute()
    // Appended immediately rather than parking a wake timer that re-arms every
    // window until wall time catches up.
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_blocked')).toBe(true)
  })

  it('crash edge is retried when the first append throws (cache committed only on success)', async () => {
    const { state, engine } = harness()
    await engine.start()
    state.throwOnNextAppend = true
    state.sessions = [sess({ name: 'w', status: 'crashed', statusEnteredAt: ISO(state.nowMs), exitCode: 1 })]
    await engine.recompute().catch(() => {}) // first append throws and propagates
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_crashed')).toBe(false)
    // Same generation still crashed → the uncommitted cache lets it retry, now succeeds.
    await engine.recompute()
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_crashed')).toBe(true)
  })

  it('idle edge fires after MIN_PROCESSING work + the debounce window', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    // active (processing) ≥ MIN_PROCESSING before idle.
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(t0), spawnedBy: 'user:web' })]
    await engine.recompute()
    const idleAt = t0 + MIN_PROCESSING_MS + 1_000
    state.nowMs = idleAt
    state.sessions = [sess({ name: 's', status: 'idle', statusEnteredAt: ISO(idleAt), spawnedBy: 'user:web' })]
    await engine.recompute()
    // Within the debounce window — no edge yet.
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(false)
    // Past the window → edge.
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS + 1
    await engine.recompute()
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(true)
    expect(state.lastSnapshot?.ready.some((i) => i.type === 'session_idle')).toBe(true)
  })

  it('counts the work before a question that the engine saw first', async () => {
    const { state, engine } = harness()
    await engine.start()
    const asked = state.nowMs
    state.sessions = [sess({ name: 'w', status: 'blocked', blockReason: 'question', statusEnteredAt: ISO(asked), workingSince: ISO(asked - 60_000), spawnedBy: 'user:web' })]
    await engine.recompute()
    const idleAt = asked + MIN_PROCESSING_MS - 500
    state.sessions = [sess({ name: 'w', status: 'idle', statusEnteredAt: ISO(idleAt), spawnedBy: 'user:web' })]
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS
    await engine.recompute()
    expect((state.events.get('proj') ?? []).map((e) => e.kind)).toContain('session_idle')
  })

  it('interrupt-derived idle produces no live session_idle edge', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(t0), spawnedBy: 'user:web' })]
    await engine.recompute()
    const idleAt = t0 + MIN_PROCESSING_MS + 1_000
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS + 1
    state.sessions = [
      sess({
        name: 's',
        status: 'idle',
        statusEnteredAt: ISO(idleAt),
        spawnedBy: 'user:web',
        idleReason: 'interrupted',
      }),
    ]

    await engine.recompute()

    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(false)
    expect(state.lastSnapshot?.ready.some((i) => i.type === 'session_idle')).toBe(false)
  })

  it('a usage limit interrupts once, also when more sessions stop or one stops again', async () => {
    const t0 = Date.parse('2026-06-20T01:00:00.000Z')
    const { state, engine } = harness()
    state.nowMs = t0
    await engine.start()
    const stopped = (name: string, at: number) =>
      sess({ name, status: 'idle', idleReason: 'limit', statusEnteredAt: ISO(at), notice: 'weekly limit', spawnedBy: 'user:web' })
    const interrupts = async (sessions: LiveSession[]) => {
      state.sessions = sessions
      await engine.recompute()
      return state.lastSnapshot!.needsYou.map((item) => item.interrupt)
    }

    expect(await interrupts([stopped('a', t0)])).toEqual([true])
    expect(await interrupts([stopped('a', t0), stopped('b', t0 + 20_000)])).toEqual([false])
    expect(await interrupts([])).toEqual([])
    expect(await interrupts([stopped('a', t0 + 60_000)])).toEqual([false])
    expect((state.events.get('proj') ?? []).map((e) => e.kind)).toEqual(['session_limit'])
  })

  it('a usage limit from before the start of the server does not interrupt', async () => {
    const { state, engine } = harness({ sessions: [sess({ name: 'a', status: 'idle', idleReason: 'limit', statusEnteredAt: ISO(1_000), notice: 'weekly limit' })] })
    await engine.start()
    await engine.recompute()
    expect(state.lastSnapshot!.needsYou.map((item) => item.interrupt)).toEqual([false])
  })

  it.each([['trust', 0], [undefined, 0], ['permission', 1]] as const)('idle after a block with the reason %s gives %i idle events', async (blockReason, count) => {
    const t0 = Date.parse('2026-06-20T01:00:00.000Z')
    const { state, engine } = harness()
    state.nowMs = t0
    await engine.start()
    state.sessions = [sess({ name: 's', status: 'blocked', blockReason, statusEnteredAt: ISO(t0) })]
    await engine.recompute()
    const idleAt = t0 + 30_000
    state.sessions = [sess({ name: 's', status: 'idle', statusEnteredAt: ISO(idleAt) })]
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS + 100
    await engine.recompute()
    expect((state.events.get('proj') ?? []).filter((e) => e.kind === 'session_idle')).toHaveLength(count)
    engine.stop()
  })

  it('trivial idle (< MIN_PROCESSING work) produces no idle edge, even past a later tick', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(t0), spawnedBy: 'user:web' })]
    await engine.recompute()
    const idleAt = t0 + 1_000 // < MIN_PROCESSING work span
    state.nowMs = idleAt
    state.sessions = [sess({ name: 's', status: 'idle', statusEnteredAt: ISO(idleAt), spawnedBy: 'user:web' })]
    await engine.recompute()
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(false)
    // Drift guard: the fixed idleAt−activeSince gate stays false no matter how far
    // `now` advances (the old now−activeSince gate would cross 15s here and fire).
    state.nowMs = idleAt + MIN_PROCESSING_MS + EDGE_DEBOUNCE_MS + 10_000
    await engine.recompute()
    await engine.recompute()
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(false)
  })

  it('idle edge is appended by the REAL wake timer (no manual recompute after idle)', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(t0), spawnedBy: 'user:web' })]
    await engine.recompute()
    const idleAt = t0 + MIN_PROCESSING_MS + 1_000
    state.nowMs = idleAt
    state.sessions = [sess({ name: 's', status: 'idle', statusEnteredAt: ISO(idleAt), spawnedBy: 'user:web' })]
    await engine.recompute() // arms the wake timer; no edge yet
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(false)
    // Advance the clock past the window and let the REAL wake timer fire the
    // recompute that appends — proves the idle wake path actually triggers.
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS + 50
    await vi.advanceTimersByTimeAsync(EDGE_DEBOUNCE_MS + 50)
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(true)
  })

  it('idle flap: the REAL wake timer reads fresh state — continued session appends nothing', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(t0), spawnedBy: 'user:web' })]
    await engine.recompute()
    const idleAt = t0 + MIN_PROCESSING_MS + 1_000
    state.nowMs = idleAt
    state.sessions = [sess({ name: 's', status: 'idle', statusEnteredAt: ISO(idleAt), spawnedBy: 'user:web' })]
    await engine.recompute() // arms the wake timer
    // User continues before the wake fires: the state file now says processing.
    // We do NOT recompute manually — the armed wake timer must itself re-read the
    // fresh snapshot, see processing, and append nothing.
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(idleAt + 500), spawnedBy: 'user:web' })]
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS + 50
    await vi.advanceTimersByTimeAsync(EDGE_DEBOUNCE_MS + 50)
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(false)
  })

  it('a live idle edge sets interrupt exactly once', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(t0), spawnedBy: 'user:web', userAt: ISO(t0) })]
    await engine.recompute()
    const idleAt = t0 + MIN_PROCESSING_MS + 1_000
    state.nowMs = idleAt
    state.sessions = [sess({ name: 's', status: 'idle', statusEnteredAt: ISO(idleAt), spawnedBy: 'user:web', userAt: ISO(t0) })]
    await engine.recompute() // no edge yet
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS + 1
    await engine.recompute() // append + project → interrupt true
    expect(state.lastSnapshot?.ready.find((i) => i.type === 'session_idle')?.interrupt).toBe(true)
    await engine.recompute() // same generation → no second toast
    expect(state.lastSnapshot?.ready.find((i) => i.type === 'session_idle')?.interrupt).toBe(false)
  })

  it('a persistently-idle session adds no second event or interrupt on a later safety tick', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(t0), spawnedBy: 'user:web' })]
    await engine.recompute()
    const idleAt = t0 + MIN_PROCESSING_MS + 1_000
    state.nowMs = idleAt
    state.sessions = [sess({ name: 's', status: 'idle', statusEnteredAt: ISO(idleAt), spawnedBy: 'user:web' })]
    await engine.recompute()
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS + 1
    await engine.recompute() // append idle edge
    expect((state.events.get('proj') ?? []).filter((e) => e.kind === 'session_idle')).toHaveLength(1)
    // A later safety-tick recompute (still idle, same generation): no re-append, no re-toast.
    state.nowMs += SAFETY_TICK_MS
    await engine.recompute()
    expect((state.events.get('proj') ?? []).filter((e) => e.kind === 'session_idle')).toHaveLength(1)
    expect(state.lastSnapshot?.ready.find((i) => i.type === 'session_idle')?.interrupt).toBe(false)
  })
})

// ── ACT auto-resolve (task leaves blocked) ───────────────────────────────────

describe('engine — ACT auto-resolves', () => {
  it('task_blocked drops out of needsYou the instant the task leaves blocked, history retained', async () => {
    const { state, engine } = harness()
    await engine.start()
    state.tasks = [task({ id: 'uxr', state: 'blocked', stateEnteredAt: ISO(state.nowMs) })]
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou.some((i) => i.type === 'task_blocked')).toBe(true)

    state.tasks = [task({ id: 'uxr', state: 'running', stateEnteredAt: ISO(state.nowMs + 1) })]
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou.some((i) => i.type === 'task_blocked')).toBe(false)
    // The durable event is still in the log (history).
    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'task_blocked')).toBe(true)
  })

  it('blocked session killed → ACT auto-resolves (status gone)', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: ISO(t0) })]
    await engine.recompute()
    state.nowMs = t0 + EDGE_DEBOUNCE_MS + 50
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou.some((i) => i.type === 'session_blocked')).toBe(true)
    state.sessions = []
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou).toHaveLength(0)
  })
})

// ── Dismiss tombstone store (prune-to-live) ──────────────────────────────────

describe('engine — dismissedActGen tombstone store is pruned to live rawAct', () => {
  it('a dismissed generation is ACKED while live (out of needsYou) and kept in the store', async () => {
    const enteredAt = ISO(900_000)
    const generation = `task_blocked:proj::uxr:${enteredAt}`
    const { state, engine } = harness({
      tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: enteredAt })],
      dismissedActGen: [generation],
    })
    await engine.start()
    // Dismissed → not surfaced; the condition is still live, so the tombstone stays.
    expect(state.lastSnapshot?.needsYou.some((i) => i.type === 'task_blocked')).toBe(false)
    expect(state.dismissedActGen.has(generation)).toBe(true)
  })

  it('drops a tombstone once its ACT condition resolves (prune-to-live)', async () => {
    const enteredAt = ISO(900_000)
    const generation = `task_blocked:proj::uxr:${enteredAt}`
    const { state, engine } = harness({
      tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: enteredAt })],
      dismissedActGen: [generation],
    })
    await engine.start()
    expect(state.dismissedActGen.has(generation)).toBe(true)

    // Task leaves blocked → the condition is no longer in live rawAct → the engine
    // prunes the tombstone from the persisted store on the next recompute.
    state.tasks = [task({ id: 'uxr', state: 'running', stateEnteredAt: ISO(900_001) })]
    await engine.recompute()
    expect(state.dismissedActGen.has(generation)).toBe(false)
    expect(state.dismissedActGen.size).toBe(0)
  })

  it('leaves a tombstone for an unrelated still-live generation untouched while pruning a resolved one', async () => {
    const aAt = ISO(900_000)
    const bAt = ISO(900_500)
    const genA = `task_blocked:proj::a:${aAt}`
    const genB = `task_blocked:proj::b:${bAt}`
    const { state, engine } = harness({
      tasks: [task({ id: 'a', state: 'blocked', stateEnteredAt: aAt }), task({ id: 'b', state: 'blocked', stateEnteredAt: bAt })],
      dismissedActGen: [genA, genB],
    })
    await engine.start()

    // a resolves, b stays blocked → only genA is pruned.
    state.tasks = [task({ id: 'a', state: 'running', stateEnteredAt: ISO(900_001) }), task({ id: 'b', state: 'blocked', stateEnteredAt: bAt })]
    await engine.recompute()
    expect(state.dismissedActGen.has(genA)).toBe(false)
    expect(state.dismissedActGen.has(genB)).toBe(true)
  })

  it('a dismissed question stays dismissed after a permission that hid it', async () => {
    const { state, engine } = harness()
    const asked = ISO(state.nowMs)
    const question = sess({ name: 'w', status: 'blocked', blockReason: 'question', statusEnteredAt: asked, workingSince: asked })
    state.dismissedActGen.add(`session_blocked:proj::w:${asked}`)
    state.sessions = [question]
    await engine.start()
    state.sessions = [sess({ name: 'w', status: 'blocked', blockReason: 'permission', statusEnteredAt: ISO(state.nowMs + 1_000), askedAt: asked })]
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou).toMatchObject([{ title: 'Needs approval' }])
    expect(state.lastSnapshot?.hidden).toEqual([`session_blocked:proj::w:${asked}`])
    state.sessions = [question]
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou).toEqual([])
  })

  it('a concurrent /dismiss add (still-live) survives a prune that drops a dead id', async () => {
    // Race: the engine reads {gDead}, then a /dismiss for the still-live gLive
    // lands on disk, then the engine removes its proven-dead set {gDead}. The
    // LOCKED subtract (current \ dead) must preserve gLive — the exact bug the
    // milestone fixes (a user's dismiss vanishing).
    const deadAt = ISO(800_000)
    const liveAt = ISO(900_000)
    const gDead = `task_blocked:proj::old:${deadAt}`
    const gLive = `task_blocked:proj::cur:${liveAt}`
    const { state, engine } = harness({
      tasks: [task({ id: 'old', state: 'blocked', stateEnteredAt: deadAt })],
      dismissedActGen: [gDead],
    })
    await engine.start() // boot: old is live, gDead stays (not pruned)
    expect(state.dismissedActGen.has(gDead)).toBe(true)

    // old resolves, cur becomes blocked (gLive is now the live condition).
    state.tasks = [task({ id: 'cur', state: 'blocked', stateEnteredAt: liveAt })]
    // A /dismiss for gLive lands AFTER the engine snapshots the store this recompute.
    state.onReadDismissed = () => { state.dismissedActGen.add(gLive); state.onReadDismissed = undefined }
    await engine.recompute()

    expect(state.dismissedActGen.has(gLive)).toBe(true) // concurrent add preserved
    expect(state.dismissedActGen.has(gDead)).toBe(false) // proven-dead id pruned
  })
})

// ── Boot reconciliation (R3) ─────────────────────────────────────────────────

describe('engine — boot reconciliation', () => {
  it('server starts after a wrapper-created crashed tombstone → event ensured, surfaces, no toast', async () => {
    const enteredAt = ISO(900_000)
    const { state, engine } = harness({
      sessions: [sess({ name: 'w', status: 'crashed', statusEnteredAt: enteredAt, exitCode: 1 })],
    })
    await engine.start()
    // Boot ensured the durable event by id-scan.
    const ev = (state.events.get('proj') ?? []).find((e) => e.kind === 'session_crashed')
    expect(ev).toBeTruthy()
    // Surfaces on the badge/bell...
    expect(state.lastSnapshot?.needsYou).toHaveLength(1)
    // ...but does NOT toast (boot-discovered predates this run).
    expect(state.lastSnapshot?.needsYou[0].interrupt).toBe(false)
  })

  it('server starts with interrupt-derived idle → no boot session_idle event', async () => {
    const enteredAt = ISO(900_000)
    const { state, engine } = harness({
      sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: enteredAt, spawnedBy: 'user:web', idleReason: 'interrupted' })],
    })

    await engine.start()

    expect((state.events.get('proj') ?? []).some((e) => e.kind === 'session_idle')).toBe(false)
    expect(state.lastSnapshot?.ready.some((i) => i.type === 'session_idle')).toBe(false)
  })

  it('restart with a still-open blocked generation that already has an event → surfaces, no re-toast', async () => {
    const enteredAt = ISO(900_000)
    const generation = `session_blocked:proj::s:${enteredAt}`
    const { state, engine } = harness({
      sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: enteredAt })],
      events: [{ id: generation, ts: enteredAt, kind: 'session_blocked', projectId: 'proj', sessionId: 's', payload: { sessionName: 's' } }],
    })
    await engine.start()
    expect(state.lastSnapshot?.needsYou).toHaveLength(1)
    expect(state.lastSnapshot?.needsYou[0].generation).toBe(generation)
    expect(state.lastSnapshot?.needsYou[0].interrupt).toBe(false)
    // No duplicate event appended.
    expect((state.events.get('proj') ?? []).filter((e) => e.id === generation)).toHaveLength(1)
  })

  it('a genuinely new live edge AFTER boot sets interrupt=true', async () => {
    const { state, engine } = harness()
    await engine.start() // empty boot
    state.sessions = [sess({ name: 'w', status: 'crashed', statusEnteredAt: ISO(state.nowMs), exitCode: 1 })]
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou[0].interrupt).toBe(true)
    // A subsequent recompute on the same generation no longer interrupts.
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou[0].interrupt).toBe(false)
  })

  it('duplicate events.jsonl ids do not re-unread (idempotent append)', async () => {
    const enteredAt = ISO(state0())
    function state0() { return 900_000 }
    const generation = `task_done:proj::uxr:${enteredAt}`
    const { state, engine } = harness({
      tasks: [task({ id: 'uxr', state: 'done', stateEnteredAt: enteredAt, agents: ['a'] })],
      events: [{ id: generation, ts: enteredAt, kind: 'task_done', projectId: 'proj', taskId: 'uxr', payload: { taskId: 'uxr', agents: ['a'] } }],
    })
    await engine.start()
    await engine.recompute()
    await engine.recompute()
    expect((state.events.get('proj') ?? []).filter((e) => e.id === generation)).toHaveLength(1)
  })
})

// ── Pin reclassification ─────────────────────────────────────────────────────

describe('engine — pin reclassifies a delegated idle into a handoff (no re-mint)', () => {
  it('pinning promotes a delegated idle to Ready on the next recompute', async () => {
    const enteredAt = ISO(900_000)
    const { state, engine } = harness({
      sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: enteredAt, spawnedBy: 'agent' })],
      events: [{ id: `session_idle:proj::s:${enteredAt}`, ts: enteredAt, kind: 'session_idle', projectId: 'proj', sessionId: 's', payload: { sessionName: 's', owner: 'DELEGATED' } }],
    })
    await engine.start()
    expect(state.lastSnapshot?.ready).toHaveLength(0) // delegated → FYI

    state.pins = { proj: new Set(['s']) }
    void engine.recompute()
    await vi.advanceTimersByTimeAsync(10)
    expect(state.lastSnapshot?.ready.some((i) => i.type === 'session_idle')).toBe(true)
  })
})

describe('engine — an old edge does not interrupt', () => {
  it('a pin on a session that finished before is no news', async () => {
    const { state, engine } = harness()
    await engine.start()
    const idleAt = state.nowMs + MIN_PROCESSING_MS + 1_000
    state.sessions = [sess({ name: 's', status: 'processing', statusEnteredAt: ISO(state.nowMs), spawnedBy: 'agent' })]
    await engine.recompute()
    state.nowMs = idleAt + EDGE_DEBOUNCE_MS
    state.sessions = [sess({ name: 's', status: 'idle', statusEnteredAt: ISO(idleAt), spawnedBy: 'agent' })]
    await engine.recompute() // delegated: history only
    expect(state.appended).toHaveLength(1)

    state.nowMs += 60 * 60_000
    state.pins = { proj: new Set(['s']) }
    await engine.recompute()
    expect(state.lastSnapshot?.ready).toMatchObject([{ type: 'session_idle', interrupt: false }])
  })

  it('the old tasks and crashes of a project that is added later are no news, a new one is', async () => {
    const { state, engine } = harness()
    await engine.start()
    state.nowMs += 24 * 60 * 60_000
    const [old, now] = [ISO(state.nowMs - 60 * 60_000), ISO(state.nowMs)]
    state.tasks = [task({ id: 'old', state: 'blocked', stateEnteredAt: old }), task({ id: 'new', state: 'blocked', stateEnteredAt: now })]
    state.sessions = [sess({ name: 'old', status: 'crashed', statusEnteredAt: old }), sess({ name: 'new', status: 'crashed', statusEnteredAt: now })]
    await engine.recompute()
    expect(state.lastSnapshot!.needsYou.map((i) => [i.generation, i.interrupt])).toEqual([
      [`session_crashed:proj::old:${old}`, false], [`task_blocked:proj::old:${old}`, false],
      [`session_crashed:proj::new:${now}`, true], [`task_blocked:proj::new:${now}`, true],
    ])
  })

  it('a block that its parent gives up does interrupt', async () => {
    const { state, engine } = harness()
    const parent = sess({ name: 'p', status: 'processing', statusEnteredAt: ISO(state.nowMs) })
    state.sessions = [parent]
    await engine.start()
    const child = sess({ name: 'c', status: 'blocked', statusEnteredAt: ISO(state.nowMs), spawnedBy: 'agent', parentSession: 'p' })
    state.sessions = [parent, child]
    state.nowMs += EDGE_DEBOUNCE_MS
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou).toEqual([])
    state.nowMs += 11 * 60_000
    await engine.recompute()
    expect(state.lastSnapshot?.needsYou).toMatchObject([{ type: 'session_blocked', interrupt: true }])
  })
})

describe('engine — which idles interrupt', () => {
  const MIN = 60_000
  /** One session `o` of the user, one agent `w` below it, and the generations that interrupted. */
  async function orchestrator(initial: Parameters<typeof harness>[0] = {}) {
    const h = harness(initial)
    const news: string[] = []
    const { broadcast } = h.engine['deps']
    h.engine['deps'].broadcast = (snap) => {
      broadcast(snap)
      for (const i of [...snap.needsYou, ...snap.ready]) if (i.interrupt) news.push(i.message)
    }
    const o = { name: 'o', spawnedBy: 'user:web' as const }
    const w = { name: 'w', spawnedBy: 'agent' as const, parentSession: 'o' }
    const set = async (...sessions: LiveSession[]) => { h.state.sessions = sessions; await h.engine.recompute() }
    /** A turn of `o` of one minute, which ends with `notice`. */
    const turn = async (notice: string, userAt: string | undefined, worker: LiveSession) => {
      const start = ISO(h.state.nowMs)
      await set(sess({ ...o, status: 'processing', statusEnteredAt: start, userAt }), worker)
      h.state.nowMs += MIN
      const idle = sess({ ...o, status: 'idle', statusEnteredAt: ISO(h.state.nowMs), userAt, notice })
      h.state.nowMs += EDGE_DEBOUNCE_MS
      await set(idle, worker)
      return idle
    }
    const works = () => sess({ ...w, status: 'processing', statusEnteredAt: ISO(h.state.nowMs) })
    const rests = () => sess({ ...w, status: 'idle', statusEnteredAt: ISO(h.state.nowMs) })
    return { ...h, news, set, turn, works, rests }
  }

  it('the answer, then nothing for the reports of agents, then one time that all is over', async () => {
    const { engine, state, news, turn, works, rests } = await orchestrator()
    await engine.start()
    const first = ISO(state.nowMs)
    await turn('started', first, works())
    await turn('report 1', first, works())
    await turn('report 2', first, works())
    expect(news).toEqual(['started'])
    const done = rests()
    await turn('all is done', first, done)
    await turn('a late report', first, done)
    expect(news).toEqual(['started', 'all is done'])
    expect(state.lastSnapshot!.ready.map((i) => i.message)).toEqual(['a late report'])

    await turn('second answer', ISO(state.nowMs), done)
    await turn('late again', state.sessions[0]!.userAt, done)
    expect(news).toEqual(['started', 'all is done', 'second answer'])
    engine.stop()
  })

  it('the end of the last agent is not the end while its report can still wake the session', async () => {
    const { engine, state, news, set, turn, works, rests } = await orchestrator()
    await engine.start()
    const userAt = ISO(state.nowMs)
    await turn('started', userAt, works())
    const waits = await turn('I wait for w', userAt, works())
    const done = rests()
    await set(waits, done)
    expect(news).toEqual(['started'])
    state.nowMs += 5_000
    await turn('w is done, all is over', userAt, done)
    expect(news).toEqual(['started', 'w is done, all is over'])
    engine.stop()
  })

  it('the last agent ends and does not wake the session: the wake timer tells it after the hold', async () => {
    const { engine, state, news, set, turn, works, rests } = await orchestrator()
    await engine.start()
    const started = await turn('started w', ISO(state.nowMs), works())
    state.nowMs += MIN
    // The user looks at the session, which marks all that is there as read.
    state.watermarks = { projectReadAt: {}, sessionReadAt: { 'proj::o': state.nowMs } }
    state.nowMs += MIN
    await set(started, rests())
    state.nowMs += EDGE_DEBOUNCE_MS
    await vi.advanceTimersByTimeAsync(EDGE_DEBOUNCE_MS)
    expect(news).toEqual(['started w'])
    state.nowMs += FINISHED_HOLD_MS
    await vi.advanceTimersByTimeAsync(FINISHED_HOLD_MS)
    expect(news).toEqual(['started w', 'started w'])
    expect(state.lastSnapshot!.ready).toMatchObject([{ title: 'Agents finished' }])
    state.nowMs += SAFETY_TICK_MS
    await engine.recompute()
    expect(news).toHaveLength(2)
    engine.stop()
  })

  it('a report within the hold is the end, and the wake timer tells it', async () => {
    const { engine, state, news, turn, works, rests } = await orchestrator()
    await engine.start()
    const userAt = ISO(state.nowMs)
    await turn('started', userAt, works())
    const done = { ...rests(), statusEnteredAt: ISO(state.nowMs + MIN - 1_000) }
    await turn('all is over', userAt, done)
    expect(news).toEqual(['started'])
    state.nowMs += FINISHED_HOLD_MS
    await vi.advanceTimersByTimeAsync(FINISHED_HOLD_MS)
    expect(news).toEqual(['started', 'all is over'])
    engine.stop()
  })

  it('a restart while the session waits for its agent does not lose the end', async () => {
    const before = await orchestrator()
    await before.engine.start()
    const started = await before.turn('started w', ISO(before.state.nowMs), before.works())
    before.engine.stop()
    const { engine, state, news, set } = await orchestrator({ sessions: before.state.sessions, events: [...before.state.events.values()].flat() })
    state.nowMs = before.state.nowMs + MIN
    await engine.start()
    expect(news).toEqual([])
    await set(started, sess({ name: 'w', status: 'idle', spawnedBy: 'agent', parentSession: 'o', statusEnteredAt: ISO(state.nowMs) }))
    state.nowMs += FINISHED_HOLD_MS
    await engine.recompute()
    expect(news).toEqual(['started w'])
    engine.stop()
  })

  it('a rename of a session at work keeps the unread answer, and a report after it is no news', async () => {
    const { engine, state, news, set, turn, works } = await orchestrator()
    await engine.start()
    const userAt = ISO(state.nowMs)
    await turn('the answer', userAt, works())
    const work = { status: 'processing' as const, statusEnteredAt: ISO(state.nowMs), userAt, sessionId: 's1', spawnedBy: 'user:web' as const }
    await set(sess({ name: 'o', ...work }), works())
    const child = { ...works(), parentSession: 'new' }
    await set(sess({ name: 'new', ...work }), child)
    expect(state.lastSnapshot!.ready).toMatchObject([{ title: 'Replied', message: 'the answer', subject: { sessionName: 'new' } }])
    state.nowMs += MIN
    const report = sess({ name: 'new', ...work, status: 'idle', statusEnteredAt: ISO(state.nowMs), notice: 'a report' })
    state.nowMs += EDGE_DEBOUNCE_MS
    await set(report, child)
    expect(news).toEqual(['the answer'])
    engine.stop()
  })

  it('a question in the text interrupts while agents work, also in Chinese', async () => {
    const { engine, state, news, turn, works } = await orchestrator()
    await engine.start()
    const userAt = ISO(state.nowMs)
    await turn('started', userAt, works())
    await turn('w1 完成。要继续吗？', userAt, works())
    expect(news).toEqual(['started', 'w1 完成。要继续吗？'])

    await turn('Still open: go on?', userAt, works())
    expect(news).toHaveLength(2)
    expect(state.lastSnapshot!.ready).toMatchObject([{ message: 'Still open: go on?', interrupt: false }])
    const next = ISO(state.nowMs)
    await turn('ok', next, works())
    await turn('And this?', next, works())
    expect(news.slice(2)).toEqual(['ok', 'And this?'])
    engine.stop()
  })

  it('the end of all work interrupts, also when it repeats a question', async () => {
    const { engine, state, news, set, turn, works, rests } = await orchestrator()
    await engine.start()
    const first = ISO(state.nowMs)
    await turn('started. Is A fine?', first, works())
    await turn('all is done. Is A fine?', first, rests())
    expect(news).toEqual(['started. Is A fine?', 'all is done. Is A fine?'])

    const waits = await turn('I wait. Is B fine?', ISO(state.nowMs), works())
    state.nowMs += MIN
    const done = rests()
    state.nowMs += FINISHED_HOLD_MS
    await set(waits, done)
    expect(news.slice(2)).toEqual(['I wait. Is B fine?', 'I wait. Is B fine?'])
    engine.stop()
  })

  it('a repeated question stays quiet while the parent has a request and after a usage limit, and neither of these is lost', async () => {
    const { engine, state, news, set, turn, works } = await orchestrator()
    await engine.start()
    const first = ISO(state.nowMs)
    await turn('Is A fine?', first, works())
    const request = async (parent: LiveSession) => {
      const w = { ...works(), status: 'blocked' as const, blockReason: 'permission', notice: 'rm cache' }
      await set(parent, w)
      state.nowMs += EDGE_DEBOUNCE_MS
      await set(parent, w)
      return w
    }
    await request(state.sessions[0]!)
    expect(state.asked).toEqual(['w'])
    await turn('Allowed. Is A fine?', first, works())
    expect(news).toEqual(['Is A fine?'])

    const stopped = sess({ name: 'o', spawnedBy: 'user:web', status: 'idle', idleReason: 'limit', statusEnteredAt: ISO(state.nowMs), userAt: first, notice: 'weekly limit' })
    const waits = await request(stopped)
    expect(state.asked).toEqual(['w'])
    expect(news.slice(1)).toEqual(['weekly limit', 'rm cache'])
    expect(state.lastSnapshot!.needsYou.map(({ title }) => title)).toEqual(['Needs approval', 'Usage limit'])

    await turn('Going on. Is A fine?', first, waits)
    await turn('Yes, A is done.', ISO(state.nowMs), works())
    expect(news.slice(3)).toEqual(['Yes, A is done.'])
    engine.stop()
  })

  /** The idle after a `/compact` is the one before it. */
  const compact = async (h: Awaited<ReturnType<typeof orchestrator>>, idle: LiveSession, ...others: LiveSession[]) => {
    await h.set({ ...idle, status: 'processing', statusEnteredAt: ISO(h.state.nowMs), notice: undefined }, ...others)
    h.state.nowMs += MIN
    await h.set(idle, ...others)
  }

  it('a `/compact` gives no row and takes none away, and the end of all work still shows', async () => {
    const h = await orchestrator()
    const { engine, state, news, set, turn, works, rests } = h
    await engine.start()
    const first = ISO(state.nowMs)
    await turn('started', first, works())
    const worker = rests()
    const idle = await turn('all merged', first, worker)
    const messages = () => state.lastSnapshot!.ready.map(({ title, message }) => [title, message])
    await compact(h, idle, worker)
    expect(messages()).toEqual([['Your turn', 'all merged']])
    state.watermarks = { ...state.watermarks, sessionReadAt: { 'proj::o': state.nowMs } }
    await compact(h, idle, worker)
    expect(messages()).toEqual([])
    expect(news).toEqual(['started', 'all merged'])

    const next = await turn('two more', ISO(state.nowMs), works())
    await set({ ...next, status: 'processing', statusEnteredAt: ISO(state.nowMs), notice: undefined }, works())
    state.nowMs += MIN
    const done = rests()
    state.nowMs += MIN
    await set(next, done)
    expect(messages()).toEqual([['Agents finished', 'two more']])
    engine.stop()
  })

  it.each([0, 300])('a `/compact` that starts %i ms after an answer does not hide it', async (ms) => {
    const h = await orchestrator()
    const { engine, state, news, set, works } = h
    await engine.start()
    const userAt = ISO(state.nowMs)
    await set(sess({ name: 'o', spawnedBy: 'user:web', status: 'processing', statusEnteredAt: userAt, userAt }), works())
    state.nowMs += MIN
    const idle = sess({ name: 'o', spawnedBy: 'user:web', status: 'idle', statusEnteredAt: ISO(state.nowMs), userAt, notice: 'THE ANSWER' })
    state.nowMs += ms
    if (ms > 0) await set(idle, works())
    await compact(h, idle, works())
    expect(news).toEqual(['THE ANSWER'])
    expect(state.lastSnapshot!.ready.map(({ message }) => message)).toEqual(['THE ANSWER'])
    engine.stop()
  })

  it('the answer that a usage limit held back interrupts when the session goes on', async () => {
    const { engine, state, news, set, turn, works } = await orchestrator()
    await engine.start()
    const first = ISO(state.nowMs)
    await set(sess({ name: 'o', spawnedBy: 'user:web', status: 'idle', idleReason: 'limit', statusEnteredAt: first, userAt: first, notice: 'weekly limit' }))
    await turn('Here it is.', first, works())
    expect(news).toEqual(['weekly limit', 'Here it is.'])
    engine.stop()
  })

  it('the run of a schedule is a quiet row, and its question interrupts', async () => {
    const { engine, state, news, set } = await orchestrator()
    await engine.start()
    const run = async (name: string, notice: string) => {
      const o = { name, spawnedBy: 'schedule' as const }
      await set(sess({ ...o, status: 'processing', statusEnteredAt: ISO(state.nowMs) }))
      state.nowMs += MIN
      const idle = sess({ ...o, status: 'idle', statusEnteredAt: ISO(state.nowMs), notice })
      state.nowMs += EDGE_DEBOUNCE_MS
      await set(idle)
    }
    await run('watch-1', 'all is well')
    expect(news).toEqual([])
    expect(state.lastSnapshot!.ready).toMatchObject([{ message: 'all is well', interrupt: false }])
    await run('watch-2', 'A job stopped. Start it again?')
    expect(news).toEqual(['A job stopped. Start it again?'])
    engine.stop()
  })

  it('a run that ends at once, such as one that is not signed in, has a row too', async () => {
    const { engine, state, news, set } = await orchestrator()
    await engine.start()
    const at = ISO(state.nowMs)
    state.nowMs += EDGE_DEBOUNCE_MS
    await set(sess({ name: 'watch-1', spawnedBy: 'schedule', status: 'idle', statusEnteredAt: at, notice: 'Not logged in' }))
    expect(state.lastSnapshot!.ready).toMatchObject([{ message: 'Not logged in', interrupt: false }])
    expect(news).toEqual([])
    engine.stop()
  })

  it('a state file with no userAt: a quiet row, and an interrupt after the first message', async () => {
    const { engine, state, news, turn, rests } = await orchestrator()
    await engine.start()
    await turn('old hook', undefined, rests())
    expect(news).toEqual([])
    expect(state.lastSnapshot!.ready).toMatchObject([{ message: 'old hook', interrupt: false }])
    await turn('answer', ISO(state.nowMs), rests())
    expect(news).toEqual(['answer'])
    engine.stop()
  })

  it('the first start of this rule: old rows leave with no interrupt, and Recent has them', async () => {
    const at = (i: number) => ISO(i * 1_000)
    const events: YacoEvent[] = Array.from({ length: 650 }, (_, i) => (
      { id: `task_done:proj::t${i}:${at(i)}`, ts: at(i), kind: 'task_done', projectId: 'proj', taskId: `t${i}`, payload: { taskId: `t${i}` } }))
    const { engine, state, news, set, turn, rests } = await orchestrator({
      events, sessions: [sess({ name: 'o', status: 'idle', statusEnteredAt: at(700), spawnedBy: 'user:web', notice: 'before', userAt: at(690) })],
    })
    await engine.start()
    await engine.recompute()
    expect(news).toEqual([])
    expect(state.lastSnapshot!.ready.map((i) => i.message)).toEqual(['before'])
    expect(state.lastSnapshot!.recent.filter((i) => i.type === 'task_done')).toHaveLength(650)
    // It was over before the start, so its next end is no news.
    await turn('a report', at(690), rests())
    expect(news).toEqual([])
    await set()
    engine.stop()
  })
})

describe('engine — boot after a restore of sessions', () => {
  it('a session that never worked is not "Your turn", one that finished a turn is', async () => {
    const at = ISO(900_000)
    const { state, engine } = harness({
      sessions: [
        sess({ name: 'restored', status: 'idle', statusEnteredAt: at, spawnedBy: 'user:web' }),
        sess({ name: 'finished', status: 'idle', statusEnteredAt: at, spawnedBy: 'user:web', notice: 'All tests pass.' }),
      ],
    })
    await engine.start()
    expect(state.lastSnapshot?.ready.map((i) => i.generation)).toEqual([`session_idle:proj::finished:${at}`])
  })
})

describe('engine — start/stop lifecycle', () => {
  it('stop clears timers without throwing', async () => {
    const { engine } = harness()
    await engine.start()
    expect(() => engine.stop()).not.toThrow()
  })
})

// ── notice threading + F2 generation-aware blocked debounce (notif-content T2) ─

describe('engine — notice in edge payload', () => {
  it('blocked edge payload carries the live notice', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: ISO(t0), blockReason: 'question', notice: 'Ship v1 or wait?' })]
    await engine.recompute()
    state.nowMs = t0 + EDGE_DEBOUNCE_MS + 50
    await engine.recompute()
    const ev = (state.events.get('proj') ?? []).find((e) => e.kind === 'session_blocked')
    expect(ev?.payload?.notice).toBe('Ship v1 or wait?')
  })

  it('task_done edge payload carries the task notice', async () => {
    const { state, engine } = harness()
    await engine.start()
    state.tasks = [task({ id: 'uxr', state: 'done', stateEnteredAt: ISO(state.nowMs), agents: ['a'], notice: 'User research synthesis' })]
    await engine.recompute()
    const ev = (state.events.get('proj') ?? []).find((e) => e.kind === 'task_done')
    expect(ev?.payload?.notice).toBe('User research synthesis')
  })

  it('(F2) a notice that fills AFTER the first blocked observation is in the appended payload', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    const enteredAt = ISO(t0)
    // First observation: blocked, NO notice yet (permission_prompt before PermissionRequest).
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: enteredAt, blockReason: 'permission' })]
    await engine.recompute()
    // The notice fills (PermissionRequest landed) BEFORE the debounce window elapses.
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: enteredAt, blockReason: 'permission', notice: 'Bash: git push origin main' })]
    await engine.recompute()
    // Past the window: the append reads the fresh snapshot, which carries the notice.
    state.nowMs = t0 + EDGE_DEBOUNCE_MS + 50
    await engine.recompute()
    const ev = (state.events.get('proj') ?? []).find((e) => e.kind === 'session_blocked')
    expect(ev?.payload?.notice).toBe('Bash: git push origin main')
  })

  it('(F2) a re-block with a new statusEnteredAt is not stranded until the safety tick', async () => {
    const { state, engine } = harness()
    await engine.start()
    const t0 = state.nowMs
    const gen1 = ISO(t0)
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: gen1, blockReason: 'question', notice: 'Q1?' })]
    await engine.recompute()
    // Re-block with a fresh generation BEFORE the first window elapses. The new
    // generation must win; the old one must never append.
    const gen2 = ISO(t0 + 1)
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: gen2, blockReason: 'permission', notice: 'Bash: rm -rf build' })]
    await engine.recompute()
    state.nowMs = t0 + 1 + EDGE_DEBOUNCE_MS + 50
    await engine.recompute()
    const blocked = (state.events.get('proj') ?? []).filter((e) => e.kind === 'session_blocked')
    // The new generation appended (with its notice); the old one never did.
    expect(blocked.some((e) => e.id === `session_blocked:proj::s:${gen2}` && e.payload?.notice === 'Bash: rm -rf build')).toBe(true)
    expect(blocked.some((e) => e.id === `session_blocked:proj::s:${gen1}`)).toBe(false)
  })

  it('boot carries per-project notice with two projects sharing a session name', async () => {
    const enteredA = ISO(1_000_000 - 60_000)
    const enteredB = ISO(1_000_000 - 30_000)
    const { state, engine } = harness({
      sessions: [
        sess({ project: 'a', name: 's', status: 'idle', statusEnteredAt: enteredA, spawnedBy: 'user:web', notice: 'A idle' }),
        sess({ project: 'b', name: 's', status: 'idle', statusEnteredAt: enteredB, spawnedBy: 'user:web', notice: 'B idle' }),
      ],
    })
    await engine.start() // boot reconciliation appends the idle edges
    const evA = (state.events.get('a') ?? []).find((e) => e.kind === 'session_idle')
    const evB = (state.events.get('b') ?? []).find((e) => e.kind === 'session_idle')
    expect(evA?.payload?.notice).toBe('A idle')
    expect(evB?.payload?.notice).toBe('B idle')
  })
})

describe('engine — blocked edge appends once (no re-append loop)', () => {
  it('(F2) a persistently-blocked session does not re-append/rebroadcast every debounce', async () => {
    const { state, engine } = harness()
    await engine.start()
    const idleTimers = vi.getTimerCount()
    const t0 = state.nowMs
    state.sessions = [sess({ name: 's', status: 'blocked', statusEnteredAt: ISO(t0), blockReason: 'permission', notice: 'Bash: x' })]
    await engine.recompute()
    // Advance past the window; the real wake timer fires a recompute that appends.
    state.nowMs = t0 + EDGE_DEBOUNCE_MS + 100
    await vi.advanceTimersByTimeAsync(EDGE_DEBOUNCE_MS + 100)
    const broadcastsAfterAppend = state.broadcasts
    // Stay blocked on the same generation; let two more windows pass with NO
    // external trigger. The settled edge must not re-arm a wake timer.
    await vi.advanceTimersByTimeAsync(EDGE_DEBOUNCE_MS * 2 + 100)
    expect(state.broadcasts).toBe(broadcastsAfterAppend)
    // Also not when another change starts a recompute.
    await engine.recompute()
    expect(vi.getTimerCount()).toBe(idleTimers)
    expect((state.events.get('proj') ?? []).filter((e) => e.kind === 'session_blocked')).toHaveLength(1)
  })
})

describe('a permission request of a child', () => {
  const lead = sess({ name: 'lead', status: 'idle', statusEnteredAt: ISO(900_000), spawnedBy: 'user:web' })
  const child = sess({ name: 'child', status: 'processing', statusEnteredAt: ISO(900_000), spawnedBy: 'agent', parentSession: 'lead' })
  const blocked = (at: number): LiveSession => ({ ...child, status: 'blocked', blockReason: 'permission', statusEnteredAt: ISO(at) })
  const started = async (sessions = [lead, child]) => {
    const h = harness({ sessions })
    await h.engine.start()
    return h
  }
  /** The child asks, and the time of the debounce is over. */
  const ask = async (h: Awaited<ReturnType<typeof started>>, parent: LiveSession[] = [lead], request = blocked(1_000_000)) => {
    h.state.sessions = [...parent, request]
    h.state.nowMs = Date.parse(request.statusEnteredAt!) + EDGE_DEBOUNCE_MS
    await h.engine.recompute()
    await vi.advanceTimersByTimeAsync(0)
  }
  const titles = (h: Awaited<ReturnType<typeof started>>) => h.state.lastSnapshot!.needsYou.map(({ title, interrupt }) => ({ title, interrupt }))
  const TOLD = [{ title: 'Needs approval', interrupt: true }]

  it('goes to its parent once, and to the user only when the time of the parent is over', async () => {
    const h = await started()
    h.state.sessions = [lead, blocked(1_000_000)]
    await h.engine.recompute()
    expect(titles(h), 'before the time of the debounce').toEqual([])
    expect(h.state.asked).toEqual([])
    await ask(h)
    await h.engine.recompute()
    expect(h.state.asked).toEqual(['child'])
    expect(titles(h)).toEqual([])
    expect(h.state.lastSnapshot!.hidden).toHaveLength(1)
    expect(h.state.lastSnapshot!.withParent).toEqual(['proj::child'])
    h.state.nowMs += ASK_PARENT_MS
    await vi.advanceTimersByTimeAsync(ASK_PARENT_MS)
    expect(titles(h)).toHaveLength(1)
    expect(h.state.interrupts).toEqual(['Needs approval'])
    expect(h.state.lastSnapshot!.withParent).toEqual([])
    h.engine.stop()
  })

  it('stays with its parent while another child is at the usage limit', async () => {
    const h = await started()
    const other = sess({ name: 'other', status: 'idle', idleReason: 'limit', statusEnteredAt: ISO(1_000_000), notice: 'weekly limit', spawnedBy: 'agent', parentSession: 'lead' })
    await ask(h, [lead, other])
    expect(h.state.asked).toEqual(['child'])
    expect(titles(h).map(({ title }) => title)).toEqual(['Usage limit'])
    expect(h.state.lastSnapshot!.withParent).toEqual(['proj::child'])
    h.state.nowMs += ASK_PARENT_MS
    await vi.advanceTimersByTimeAsync(ASK_PARENT_MS)
    expect(titles(h).map(({ title }) => title)).toEqual(['Needs approval', 'Usage limit'])
    expect(h.state.interrupts).toEqual(['Usage limit', 'Needs approval'])
    h.engine.stop()
  })

  it('never reaches the user when it is over in time', async () => {
    const h = await started()
    await ask(h)
    h.state.sessions = [lead, child]
    h.state.nowMs += ASK_PARENT_MS
    await vi.advanceTimersByTimeAsync(ASK_PARENT_MS)
    expect(titles(h)).toEqual([])
    expect(h.state.interrupts).toEqual([])
    h.engine.stop()
  })

  it.each<[string, () => Promise<boolean>]>([
    ['was not told', async () => false],
    ['could not be told', async () => { throw new Error('no yaco') }],
  ])('goes to the user at once when the parent %s', async (_why, result) => {
    const h = await started()
    h.state.askParent = async () => { await new Promise((done) => setTimeout(done, 10)); return result() }
    await ask(h)
    expect(titles(h)).toEqual([])
    await vi.advanceTimersByTimeAsync(10)
    expect(titles(h)).toEqual(TOLD)
    h.engine.stop()
  })

  it.each<[string, LiveSession[]]>([
    ['is gone', []],
    ['waits for the user too', [{ ...lead, status: 'blocked', blockReason: 'permission' }]],
    ['crashed', [{ ...lead, status: 'crashed' }]],
    ['is at the usage limit', [{ ...lead, idleReason: 'limit', notice: 'weekly limit' }]],
  ])('goes to the user when the parent %s, before and after it was told', async (_why, parent) => {
    const before = await started()
    await ask(before, parent)
    expect(before.state.asked).toEqual([])
    expect(titles(before)).toContainEqual(TOLD[0])
    before.engine.stop()
    const after = await started()
    await ask(after)
    after.state.sessions = [...parent, blocked(1_000_000)]
    await after.engine.recompute()
    expect(titles(after)).toContainEqual(TOLD[0])
    after.engine.stop()
  })

  it('goes to the user when the user watches the child (a pin)', async () => {
    const h = await started()
    h.state.pins = { proj: new Set(['child']) }
    await ask(h)
    expect(h.state.asked).toEqual([])
    expect(titles(h)).toEqual(TOLD)
    h.engine.stop()
  })

  it.each([['with an alert', 30_000, true], ['without one when it is old', 180_000, false]])('goes to the user after a restart of the server, %s', async (_how, age, interrupt) => {
    const h = harness({ sessions: [lead, blocked(1_000_000 - age)] })
    await h.engine.start()
    expect(h.state.asked).toEqual([])
    expect(titles(h)).toEqual([{ title: 'Needs approval', interrupt }])
    h.engine.stop()
  })

  it('keeps its time when the child gets another name', async () => {
    const h = await started([lead, { ...child, sessionId: 's1' }])
    const request = { ...blocked(1_000_000), sessionId: 's1' }
    await ask(h, [lead], request)
    h.state.nowMs = 1_000_000 + ASK_PARENT_MS - 5_000
    h.state.sessions = [lead, { ...request, name: 'renamed' }]
    await h.engine.recompute()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.state.asked).toEqual(['child', 'renamed'])
    expect(titles(h)).toEqual([])
    h.state.nowMs += 7_000
    await h.engine.recompute()
    expect(h.state.interrupts).toEqual(['Needs approval'])
    h.engine.stop()
  })

  it('finds a parent in another project', async () => {
    const h = await started()
    await ask(h, [{ ...lead, project: 'other' }])
    expect(h.state.asked).toEqual(['child'])
    expect(titles(h)).toEqual([])
    h.engine.stop()
  })
})
