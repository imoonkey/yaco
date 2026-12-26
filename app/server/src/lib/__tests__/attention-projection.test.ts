import { describe, it, expect } from 'vitest'
import {
  projectAttention,
  ownerClass,
  sessionGenerationId,
  taskGenerationId,
  openAndReviewGenerations,
  type ProjectionInput,
  type LiveSession,
  type LiveTask,
  workBelowEndedAt,
} from '../attention-projection'
import type { YacoEvent } from '../eventsLog'

// ── Builders ─────────────────────────────────────────────────────────────────

function ev(partial: Partial<YacoEvent> & Pick<YacoEvent, 'kind'>): YacoEvent {
  return {
    id: partial.id ?? `${partial.kind}:auto`,
    ts: partial.ts ?? '2026-06-10T00:00:00.000Z',
    projectId: partial.projectId ?? 'proj',
    kind: partial.kind,
    ...(partial.taskId !== undefined ? { taskId: partial.taskId } : {}),
    ...(partial.sessionId !== undefined ? { sessionId: partial.sessionId } : {}),
    ...(partial.payload !== undefined ? { payload: partial.payload } : {}),
  }
}

function sess(partial: Partial<LiveSession> & Pick<LiveSession, 'name' | 'status'>): LiveSession {
  return { project: 'proj', ...partial }
}

function task(partial: Partial<LiveTask> & Pick<LiveTask, 'id' | 'state'>): LiveTask {
  return { project: 'proj', agents: [], ...partial }
}

/** A fixed, deterministic "now" for the projector's freshness guard. Individual
 *  tests override `nowMs`/`dismissedActGen` via `partial`. */
const DEFAULT_NOW_MS = Date.parse('2026-06-10T12:00:00.000Z')

function input(partial: Partial<ProjectionInput>): ProjectionInput {
  return {
    events: [],
    sessions: [],
    tasks: [],
    pins: {},
    watermarks: { projectReadAt: {}, sessionReadAt: {} },
    nowMs: DEFAULT_NOW_MS,
    dismissedActGen: new Set(),
    ...partial,
  }
}

// ── Generation ids ─────────────────────────────────────────────────────────

describe('generation ids', () => {
  it('session generation = <type>:<proj>::<name>:<enteredAt>', () => {
    expect(sessionGenerationId('session_blocked', 'p', 's', 'T1')).toBe('session_blocked:p::s:T1')
  })
  it('task generation = <type>:<proj>::<id>:<enteredAt>', () => {
    expect(taskGenerationId('task_done', 'p', 'uxr', 'T1')).toBe('task_done:p::uxr:T1')
  })
})

// ── ownerClass fail-safe (spec §5.2) ─────────────────────────────────────────

describe('ownerClass', () => {
  const row = { project: 'p', name: 's' }

  it('user:* → OWNED', () => {
    expect(ownerClass({ ...row, spawnedBy: 'user:web' })).toBe('OWNED')
    expect(ownerClass({ ...row, spawnedBy: 'user:terminal' })).toBe('OWNED')
  })
  it('agent → DELEGATED', () => {
    expect(ownerClass({ ...row, spawnedBy: 'agent' })).toBe('DELEGATED')
    expect(ownerClass({ ...row, spawnedBy: 'agent' }, { p: new Set(['t']), q: new Set(['s']) })).toBe('DELEGATED')
  })
  it('pinned agent → OWNED (pin promotion)', () => {
    expect(ownerClass({ ...row, spawnedBy: 'agent' }, { p: new Set(['s']) })).toBe('OWNED')
  })
  it('missing spawnedBy → OWNED (fail-safe: notify, do not hide)', () => {
    expect(ownerClass(row)).toBe('OWNED')
  })
})

// ── ACT: open derived from live snapshot (spec §11.2) ───────────────────────

describe('ACT — open derived from live status', () => {
  it('blocked session → one open action item with a stable generation', () => {
    const snap = projectAttention(
      input({ sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: 'T1', blockReason: 'permission' })] }),
    )
    expect(snap.needsYou).toHaveLength(1)
    expect(snap.needsYou[0]).toMatchObject({
      type: 'session_blocked',
      tier: 'action',
      generation: 'session_blocked:proj::s:T1',
      title: 'Needs approval',
    })
  })

  it('crashed session → one open critical item carrying exit code', () => {
    const snap = projectAttention(
      input({ sessions: [sess({ name: 'w', status: 'crashed', statusEnteredAt: 'T2', exitCode: 1 })] }),
    )
    expect(snap.needsYou).toHaveLength(1)
    expect(snap.needsYou[0]).toMatchObject({ type: 'session_crashed', tier: 'critical', title: 'Crashed (exit 1)' })
  })

  it('blocked → resolved: no open item when status leaves blocked (auto-resolve)', () => {
    const snap = projectAttention(input({ sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T3' })] }))
    expect(snap.needsYou).toHaveLength(0)
  })

  it('delegated block with no live parent fails open and pages', () => {
    const snap = projectAttention(
      input({ sessions: [sess({ name: 'child', status: 'blocked', statusEnteredAt: 'T1', spawnedBy: 'agent' })] }),
    )
    expect(snap.needsYou).toHaveLength(1)
    expect(snap.needsYou[0].type).toBe('session_blocked')
  })

  it('task blocked → open action item; auto-resolves when task leaves blocked', () => {
    const open = projectAttention(input({ tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: 'T1' })] }))
    expect(open.needsYou).toHaveLength(1)
    expect(open.needsYou[0]).toMatchObject({ type: 'task_blocked', tier: 'action', title: 'Task blocked: uxr' })

    const resolved = projectAttention(input({ tasks: [task({ id: 'uxr', state: 'running', stateEnteredAt: 'T2' })] }))
    expect(resolved.needsYou).toHaveLength(0)
  })

  it('blocked session without statusEnteredAt is not surfaced (no stable generation)', () => {
    const snap = projectAttention(input({ sessions: [sess({ name: 's', status: 'blocked' })] }))
    expect(snap.needsYou).toHaveLength(0)
  })
})

// ── ACT no-dedup: each live condition is its own independently-dismissible row ─

describe('ACT — no dedup fold (each condition is its own row)', () => {
  it('a task_blocked and a bound session_blocked are two independent rows', () => {
    const snap = projectAttention(
      input({
        sessions: [sess({ name: 'a', status: 'blocked', statusEnteredAt: 'T1' })],
        tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: 'T1', agents: ['a'] })],
      }),
    )
    expect(snap.needsYou).toHaveLength(2)
    expect(snap.needsYou.map((i) => i.type).sort()).toEqual(['session_blocked', 'task_blocked'])
    // No row folds a count: each is a single, distinct generation.
    expect(snap.needsYou.every((i) => i.count === 1)).toBe(true)
  })

  it('multiple bound blocked sessions stay distinct rows beside the task row', () => {
    const snap = projectAttention(
      input({
        sessions: [
          sess({ name: 'a', status: 'blocked', statusEnteredAt: 'T1' }),
          sess({ name: 'b', status: 'blocked', statusEnteredAt: 'T1' }),
        ],
        tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: 'T1', agents: ['a', 'b'] })],
      }),
    )
    expect(snap.needsYou).toHaveLength(3)
    expect(snap.needsYou.filter((i) => i.type === 'session_blocked')).toHaveLength(2)
    expect(snap.needsYou.filter((i) => i.type === 'task_blocked')).toHaveLength(1)
  })

  it('a session_blocked NOT bound to a blocked task is still its own row', () => {
    const snap = projectAttention(
      input({
        sessions: [sess({ name: 'lonely', status: 'blocked', statusEnteredAt: 'T1' })],
        tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: 'T1', agents: ['other'] })],
      }),
    )
    expect(snap.needsYou).toHaveLength(2)
  })
})

// ── ACT disposition pass: dismiss tombstone + owner routing (design §core) ────

describe('ACT disposition — dismiss tombstone (ACKED)', () => {
  const T_BLOCK = '2026-06-19T11:59:00.000Z'
  const blockedGen = sessionGenerationId('session_blocked', 'proj', 's', T_BLOCK)
  const blockEvent = ev({
    id: blockedGen,
    ts: T_BLOCK,
    kind: 'session_blocked',
    sessionId: 's',
    payload: { sessionName: 's', blockReason: 'question' },
  })

  it('dismissing a generation drops it from needsYou and surfaces it once in Recent', () => {
    const snap = projectAttention(
      input({
        events: [blockEvent],
        sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' })],
        dismissedActGen: new Set([blockedGen]),
      }),
    )
    expect(snap.needsYou).toHaveLength(0)
    expect(snap.recent.filter((r) => r.generation === blockedGen)).toHaveLength(1)
    expect(snap.global).toEqual({ count: 0, color: null })
  })

  it('without the tombstone the same live condition pages (NEEDS_YOU, not Recent)', () => {
    const snap = projectAttention(
      input({
        events: [blockEvent],
        sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' })],
      }),
    )
    expect(snap.needsYou).toHaveLength(1)
    expect(snap.recent.some((r) => r.generation === blockedGen)).toBe(false)
  })

  it('a re-entry (new generation id) re-surfaces even though the prior was future-dated + dismissed', () => {
    // Prior generation was future-dated (clock skew) and dismissed; a watermark
    // would also suppress the re-entry. The tombstone is exact-generation, so the
    // session re-blocking at a new statusEnteredAt mints a fresh id that pages.
    const futureGen = sessionGenerationId('session_blocked', 'proj', 's', '2026-06-20T00:00:00.000Z')
    const reEntryAt = '2026-06-19T11:59:30.000Z'
    const reEntryGen = sessionGenerationId('session_blocked', 'proj', 's', reEntryAt)
    const snap = projectAttention(
      input({
        sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: reEntryAt, spawnedBy: 'user:web' })],
        dismissedActGen: new Set([futureGen]),
      }),
    )
    expect(snap.needsYou).toHaveLength(1)
    expect(snap.needsYou[0].generation).toBe(reEntryGen)
  })
})

describe('ACT disposition — owner routing for delegated session_blocked', () => {
  const T_BLOCK = '2026-06-19T11:59:00.000Z'
  const ENTERED = Date.parse(T_BLOCK)

  // A delegated child block under a parent in some state, with an overridable clock.
  const delegated = (parent: LiveSession | null, nowMs: number) =>
    projectAttention(
      input({
        nowMs,
        sessions: [
          sess({ name: 'child', status: 'blocked', statusEnteredAt: T_BLOCK, spawnedBy: 'agent', parentSession: 'parent' }),
          ...(parent ? [parent] : []),
        ],
      }),
    )

  it('a parent that asked a question but goes on with its work still owns the block', () => {
    const parent = sess({ name: 'parent', status: 'blocked', blockReason: 'question', statusEnteredAt: T_BLOCK, workingSince: T_BLOCK, spawnedBy: 'user:web' })
    expect(delegated({ ...parent, workingSince: undefined }, ENTERED + 1_000).needsYou).toHaveLength(2)
    expect(delegated(parent, ENTERED + 1_000).needsYou).toHaveLength(1)
  })

  it('fresh `processing` same-project parent SUPPRESSES — shown nowhere', () => {
    const childGen = sessionGenerationId('session_blocked', 'proj', 'child', T_BLOCK)
    const snap = projectAttention(
      input({
        nowMs: ENTERED + 1_000, // 1s after the block → fresh
        // A durable block event exists; SUPPRESSED must keep it out of Recent too.
        events: [ev({ id: childGen, ts: T_BLOCK, kind: 'session_blocked', sessionId: 'child', payload: { sessionName: 'child' } })],
        sessions: [
          sess({ name: 'child', status: 'blocked', statusEnteredAt: T_BLOCK, spawnedBy: 'agent', parentSession: 'parent' }),
          sess({ name: 'parent', status: 'processing', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' }),
        ],
      }),
    )
    expect(snap.needsYou).toHaveLength(0)
    expect(snap.recent.some((r) => r.generation === childGen)).toBe(false)
    // Its push, when it surfaced before, waits.
    expect(snap.hidden).toEqual([childGen])
    expect(snap.global).toEqual({ count: 0, color: null })
  })

  it('escalates when the parent is gone (missing → fail open)', () => {
    const snap = delegated(null, ENTERED + 1_000)
    expect(snap.needsYou).toHaveLength(1)
    expect(snap.needsYou[0].type).toBe('session_blocked')
  })

  it('escalates when the parent is idle (not processing)', () => {
    const parent = sess({ name: 'parent', status: 'idle', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' })
    expect(delegated(parent, ENTERED + 1_000).needsYou).toHaveLength(1)
  })

  it('escalates when the parent is starting (processing-only suppression)', () => {
    const parent = sess({ name: 'parent', status: 'starting', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' })
    expect(delegated(parent, ENTERED + 1_000).needsYou).toHaveLength(1)
  })

  it('escalates when the block is grace-expired under a processing parent', () => {
    const parent = sess({ name: 'parent', status: 'processing', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' })
    const GRACE_MS = 10 * 60 * 1000
    expect(delegated(parent, ENTERED + GRACE_MS + 1).needsYou).toHaveLength(1)
  })

  it('escalates when the block is future-dated under a processing parent (enteredMs > nowMs)', () => {
    const parent = sess({ name: 'parent', status: 'processing', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' })
    expect(delegated(parent, ENTERED - 1_000).needsYou).toHaveLength(1)
  })

  it('escalates when statusEnteredAt is unparseable under a fresh processing parent (fail open)', () => {
    // An unparseable statusEnteredAt must NOT compute as fresh (item.tsMs would
    // collapse it to 0 and, with nowMs=0, spuriously suppress). It pages.
    const snap = projectAttention(
      input({
        nowMs: 0,
        sessions: [
          sess({ name: 'child', status: 'blocked', statusEnteredAt: 'not-a-date', spawnedBy: 'agent', parentSession: 'parent' }),
          sess({ name: 'parent', status: 'processing', statusEnteredAt: 'not-a-date', spawnedBy: 'user:web' }),
        ],
      }),
    )
    expect(snap.needsYou).toHaveLength(1)
    expect(snap.needsYou[0].type).toBe('session_blocked')
  })

  it('escalates when the immediate parent is in a different project (cross-project → fail open)', () => {
    // Same parent NAME but registered under another project: the same-project
    // lookup misses, so the block fails open and pages.
    const snap = projectAttention(
      input({
        nowMs: ENTERED + 1_000,
        sessions: [
          sess({ name: 'child', status: 'blocked', statusEnteredAt: T_BLOCK, spawnedBy: 'agent', parentSession: 'parent' }),
          { project: 'other', name: 'parent', status: 'processing', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' },
        ],
      }),
    )
    expect(snap.needsYou).toHaveLength(1)
  })
})

describe('ACT disposition — always-page conditions', () => {
  const T_BLOCK = '2026-06-19T11:59:00.000Z'

  it('a pinned delegated block, a crash, and a task_blocked all page (NEEDS_YOU)', () => {
    const snap = projectAttention(
      input({
        // Pin promotes the delegated child to OWNED even with a fresh processing parent.
        nowMs: Date.parse(T_BLOCK) + 1_000,
        pins: { proj: new Set(['child']) },
        sessions: [
          sess({ name: 'child', status: 'blocked', statusEnteredAt: T_BLOCK, spawnedBy: 'agent', parentSession: 'parent' }),
          sess({ name: 'parent', status: 'processing', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' }),
          sess({ name: 'crashed', status: 'crashed', statusEnteredAt: T_BLOCK, exitCode: 1, spawnedBy: 'agent' }),
        ],
        tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: T_BLOCK })],
      }),
    )
    const types = snap.needsYou.map((i) => i.type).sort()
    expect(types).toEqual(['session_blocked', 'session_crashed', 'task_blocked'])
  })

  it('a delegated crash pages even under a fresh processing parent (crash always SURFACE)', () => {
    const snap = projectAttention(
      input({
        nowMs: Date.parse(T_BLOCK) + 1_000,
        sessions: [
          sess({ name: 'child', status: 'crashed', statusEnteredAt: T_BLOCK, exitCode: 2, spawnedBy: 'agent', parentSession: 'parent' }),
          sess({ name: 'parent', status: 'processing', statusEnteredAt: T_BLOCK, spawnedBy: 'user:web' }),
        ],
      }),
    )
    expect(snap.needsYou).toHaveLength(1)
    expect(snap.needsYou[0].type).toBe('session_crashed')
  })

  it('a dismissed task_blocked falls to Recent once (ACKED), not needsYou', () => {
    const gen = taskGenerationId('task_blocked', 'proj', 'uxr', T_BLOCK)
    const snap = projectAttention(
      input({
        events: [ev({ id: gen, ts: T_BLOCK, kind: 'task_blocked', taskId: 'uxr', payload: { taskId: 'uxr' } })],
        tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: T_BLOCK })],
        dismissedActGen: new Set([gen]),
      }),
    )
    expect(snap.needsYou).toHaveLength(0)
    expect(snap.recent.filter((r) => r.generation === gen)).toHaveLength(1)
  })
})

// ── History tense — every ACT Recent row is muted past-tense (T3) ────────────

describe('history tense — ACT Recent rows are tier:fyi + past-tense', () => {
  const T = '2026-06-19T11:59:00.000Z'
  const LATER = '2026-06-19T11:59:30.000Z'

  const blockEvent = (blockReason?: string) =>
    ev({
      id: sessionGenerationId('session_blocked', 'proj', 's', T),
      ts: T,
      kind: 'session_blocked',
      sessionId: 's',
      payload: { sessionName: 's', ...(blockReason ? { blockReason } : {}) },
    })

  // ── Dismissed-live ACT rows: still-live condition the user dismissed → ACKED,
  //    so it falls to Recent muted past-tense (never the live open-question copy).
  it('dismissed-live session_blocked (question) → fyi "Had a question", never "Has a question"', () => {
    const gen = sessionGenerationId('session_blocked', 'proj', 's', T)
    const snap = projectAttention(
      input({
        events: [blockEvent('question')],
        sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: T, spawnedBy: 'user:web' })],
        dismissedActGen: new Set([gen]),
      }),
    )
    expect(snap.needsYou).toHaveLength(0)
    expect(snap.recent.find((r) => r.generation === gen)).toMatchObject({
      type: 'session_blocked',
      tier: 'fyi',
      title: 'Had a question',
    })
  })

  it('dismissed-live session_blocked (permission) → fyi "Was blocked", never "Needs approval"', () => {
    const gen = sessionGenerationId('session_blocked', 'proj', 's', T)
    const snap = projectAttention(
      input({
        events: [blockEvent('permission')],
        sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: T, spawnedBy: 'user:web' })],
        dismissedActGen: new Set([gen]),
      }),
    )
    const row = snap.recent.find((r) => r.generation === gen)
    expect(row).toMatchObject({ tier: 'fyi', title: 'Was blocked' })
    expect(row?.title).not.toBe('Needs approval')
  })

  it('dismissed-live session_crashed → fyi past-tense crash copy', () => {
    const gen = sessionGenerationId('session_crashed', 'proj', 'w', T)
    const snap = projectAttention(
      input({
        events: [ev({ id: gen, ts: T, kind: 'session_crashed', sessionId: 'w', payload: { sessionName: 'w', exitCode: 1 } })],
        sessions: [sess({ name: 'w', status: 'crashed', statusEnteredAt: T, exitCode: 1, spawnedBy: 'user:web' })],
        dismissedActGen: new Set([gen]),
      }),
    )
    expect(snap.needsYou).toHaveLength(0)
    expect(snap.recent.find((r) => r.generation === gen)).toMatchObject({
      type: 'session_crashed',
      tier: 'fyi',
      title: 'Crashed (exit 1)',
    })
  })

  it('dismissed-live task_blocked → fyi "Was blocked: <id>", never "Task blocked: <id>"', () => {
    const gen = taskGenerationId('task_blocked', 'proj', 'uxr', T)
    const snap = projectAttention(
      input({
        events: [ev({ id: gen, ts: T, kind: 'task_blocked', taskId: 'uxr', payload: { taskId: 'uxr' } })],
        tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: T })],
        dismissedActGen: new Set([gen]),
      }),
    )
    const row = snap.recent.find((r) => r.generation === gen)
    expect(row).toMatchObject({ type: 'task_blocked', tier: 'fyi', title: 'Was blocked: uxr' })
    expect(row?.title).not.toBe('Task blocked: uxr')
  })

  // ── Resolved transitions: the live condition left blocked (no durable "resumed"
  //    edge exists), so the past block event falls to Recent past-tense.
  it('blocked→processing (no idle edge) → past-tense in Recent, not needsYou', () => {
    const gen = sessionGenerationId('session_blocked', 'proj', 's', T)
    const snap = projectAttention(
      input({
        events: [blockEvent('permission')],
        sessions: [sess({ name: 's', status: 'processing', statusEnteredAt: LATER, spawnedBy: 'user:web' })],
      }),
    )
    expect(snap.needsYou).toHaveLength(0)
    expect(snap.recent.find((r) => r.generation === gen)).toMatchObject({ tier: 'fyi', title: 'Was blocked' })
  })

  it('blocked→gone (session absent from live) → past-tense in Recent', () => {
    const gen = sessionGenerationId('session_blocked', 'proj', 's', T)
    const snap = projectAttention(input({ events: [blockEvent('permission')], sessions: [] }))
    expect(snap.needsYou).toHaveLength(0)
    expect(snap.recent.find((r) => r.generation === gen)).toMatchObject({ tier: 'fyi', title: 'Was blocked' })
  })

  for (const state of ['running', 'cancelled', 'done'] as const) {
    it(`task blocked→${state} → past-tense "Was blocked: <id>" in Recent`, () => {
      const gen = taskGenerationId('task_blocked', 'proj', 'uxr', T)
      const snap = projectAttention(
        input({
          events: [ev({ id: gen, ts: T, kind: 'task_blocked', taskId: 'uxr', payload: { taskId: 'uxr' } })],
          tasks: [task({ id: 'uxr', state, stateEnteredAt: LATER })],
        }),
      )
      expect(snap.needsYou).toHaveLength(0)
      expect(snap.recent.find((r) => r.generation === gen)).toMatchObject({
        type: 'task_blocked',
        tier: 'fyi',
        title: 'Was blocked: uxr',
      })
    })
  }

  // ── A live SUPPRESSED delegated block is held out of Recent (shownElsewhere),
  //    even though a durable block event exists — it must not leak into history.
  it('a live SUPPRESSED delegated block is absent from Recent (not leaked as any tense)', () => {
    const childGen = sessionGenerationId('session_blocked', 'proj', 'child', T)
    const snap = projectAttention(
      input({
        nowMs: Date.parse(T) + 1_000, // fresh → parent owns it → SUPPRESS
        events: [ev({ id: childGen, ts: T, kind: 'session_blocked', sessionId: 'child', payload: { sessionName: 'child' } })],
        sessions: [
          sess({ name: 'child', status: 'blocked', statusEnteredAt: T, spawnedBy: 'agent', parentSession: 'parent' }),
          sess({ name: 'parent', status: 'processing', statusEnteredAt: T, spawnedBy: 'user:web' }),
        ],
      }),
    )
    expect(snap.needsYou).toHaveLength(0)
    expect(snap.recent.some((r) => r.generation === childGen)).toBe(false)
    // Its push, when it surfaced before, waits.
    expect(snap.hidden).toEqual([childGen])
  })
})

// ── REVIEW: owned idle, delegated FYI, unread math, supersede ────────────────

describe('REVIEW — session_idle owner routing', () => {
  // The id mirrors a real session_idle generation: derived from the session's
  // statusEnteredAt (the generation key) so it matches what buildReview re-derives
  // from the live session. First arg is therefore the generation key, not an id.
  const idleEvent = (enteredAt: string, ts: string, name = 's', owner?: string) =>
    ev({
      id: sessionGenerationId('session_idle', 'proj', name, enteredAt),
      ts,
      kind: 'session_idle',
      sessionId: name,
      payload: { sessionName: name, owner },
    })

  it('gives the start of an answer without Markdown, and keeps the message', () => {
    const event = idleEvent('T', '2026-06-10T00:00:05.000Z')
    const notice = `## Result **All** green ${'修'.repeat(300)}`
    const { ready: [item] } = projectAttention(input({
      events: [{ ...event, payload: { ...event.payload, notice } }],
      sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'user:web' })],
    }))
    expect(item!.message).toBe(notice)
    expect(item!.answer).toMatch(/^Result All green 修+…$/)
    expect([...item!.answer!]).toHaveLength(200)
  })

  it('owned idle (live user:web session) → Ready, unread above watermark', () => {
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z')],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'user:web' })],
      }),
    )
    expect(snap.ready).toHaveLength(1)
    expect(snap.ready[0]).toMatchObject({ type: 'session_idle', tier: 'handoff', title: 'Your turn' })
  })

  it('interrupt-derived idle is not Ready and not Recent even with a stale durable event', () => {
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z')],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'user:web', idleReason: 'interrupted' })],
      }),
    )
    expect(snap.ready).toHaveLength(0)
    expect(snap.recent.some((r) => r.type === 'session_idle')).toBe(false)
    expect(snap.global).toEqual({ count: 0, color: null })
  })

  it('interrupt-derived idle suppression keeps older normal idle history visible', () => {
    const snap = projectAttention(
      input({
        events: [
          idleEvent('T1', '2026-06-10T00:00:01.000Z'),
          idleEvent('T2', '2026-06-10T00:00:05.000Z'),
        ],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T2', spawnedBy: 'user:web', idleReason: 'interrupted' })],
      }),
    )

    expect(snap.ready).toHaveLength(0)
    expect(snap.recent.some((r) => r.generation === sessionGenerationId('session_idle', 'proj', 's', 'T1'))).toBe(true)
    expect(snap.recent.some((r) => r.generation === sessionGenerationId('session_idle', 'proj', 's', 'T2'))).toBe(false)
  })

  const TEXT = "You've hit your weekly limit · resets Dec 26, 4pm"
  const stopped = (name: string, at: string, extra: Partial<LiveSession> = {}) =>
    sess({ name, status: 'idle', idleReason: 'limit', statusEnteredAt: at, notice: TEXT, ...extra })

  it('sessions that one usage limit stopped are one row, and none is your turn', () => {
    const at = '2026-06-10T00:00:05.000Z'
    const snap = projectAttention(input({
      events: [idleEvent(at, at)],
      sessions: [
        stopped('later', '2026-06-10T00:00:30.000Z', { project: 'other', spawnedBy: 'agent' }),
        stopped('s', at, { spawnedBy: 'user:web' }),
        stopped('short', at, { notice: 'Another limit' }),
      ],
    }))
    expect(snap.ready).toEqual([])
    expect(snap.needsYou.map(({ title, message, subject }) => [title, message, subject.kind === 'sessions' && subject.sessions])).toEqual([
      ['Usage limit', TEXT, [{ project: 'proj', name: 's' }, { project: 'other', name: 'later' }]],
      ['Usage limit', 'Another limit', [{ project: 'proj', name: 'short' }]],
    ])
    expect(snap.global.count).toBe(2)
    expect(snap.badgesByProject).toEqual({})
  })

  it.each(['resets Dec 26, 4pm', 'resets 6pm', 'resets 1:30am'])('the row of a limit stays the same one when the first session goes on: %s', (notice) => {
    const ids = (...sessions: LiveSession[]) => projectAttention(input({ sessions })).needsYou.map((item) => item.generation)
    const at = (day: number, hour: number, minute: number) => new Date(2026, 5, day, hour, minute).toISOString()
    const early = stopped('early', at(10, 23, 50), { notice })
    const late = stopped('late', at(11, 0, 20), { notice })
    expect(ids(early, late)).toHaveLength(1)
    expect(ids(late)).toEqual(ids(early, late))
    if (!notice.includes('Dec')) expect(ids(stopped('next', at(12, 0, 20), { notice }))).not.toEqual(ids(late))
  })

  it('the limit of the next day has a row of its own, also when the row of the first is dismissed', () => {
    const at = (day: number) => new Date(2026, 5, day, 12).toISOString()
    const sessions = [10, 11].map((day) => stopped(`day-${day}`, at(day), { notice: 'resets 6pm' }))
    const both = projectAttention(input({ sessions })).needsYou
    const names = (items: typeof both) => items.map(({ subject }) => subject.kind === 'sessions' && subject.sessions.map(({ name }) => name))
    expect(names(both)).toEqual([['day-10'], ['day-11']])
    expect(names(projectAttention(input({ sessions, dismissedActGen: new Set([both[0]!.generation]) })).needsYou)).toEqual([['day-11']])
  })

  it('a parent whose agent stopped at the limit is not finished, but its own last turn shows', () => {
    const at = '2026-06-10T00:00:05.000Z'
    const child = stopped('child', at, { parentSession: 's', spawnedBy: 'agent' })
    expect(workBelowEndedAt('s', [child], true)).toBeNull()
    const snap = projectAttention(input({ events: [idleEvent(at, at)], sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: at, spawnedBy: 'user:web' }), child] }))
    expect(snap.ready.map(({ title }) => title)).toEqual(['Your turn'])
  })

  it('delegated idle (agent-spawned, unpinned) → FYI: never Ready, only history', () => {
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z', 's', 'DELEGATED')],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'agent' })],
      }),
    )
    expect(snap.ready).toHaveLength(0)
    expect(snap.recent.some((r) => r.type === 'session_idle' && r.tier === 'fyi')).toBe(true)
  })

  it('pin promotes a delegated idle into a Ready handoff', () => {
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z', 's')],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'agent' })],
        pins: { proj: new Set(['s']) },
      }),
    )
    expect(snap.ready).toHaveLength(1)
    expect(snap.ready[0].type).toBe('session_idle')
  })

  it('idle below project watermark is acked (not Ready)', () => {
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z')],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'user:web' })],
        watermarks: { projectReadAt: { proj: Date.parse('2026-06-10T00:00:10.000Z') }, sessionReadAt: {} },
      }),
    )
    expect(snap.ready).toHaveLength(0)
  })

  it('unread math takes the MAX of project + session watermark', () => {
    // project watermark is below; session watermark is above → acked.
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z')],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'user:web' })],
        watermarks: {
          projectReadAt: { proj: Date.parse('2026-06-10T00:00:01.000Z') },
          sessionReadAt: { 'proj::s': Date.parse('2026-06-10T00:00:10.000Z') },
        },
      }),
    )
    expect(snap.ready).toHaveLength(0)
  })

  it('≤1 idle supersede: only newest idle generation is Ready, older stays in history', () => {
    // Two distinct generation keys; the live session sits on the NEWER one (T2),
    // so only that generation is the current "your turn". The older (T1) idle
    // event is superseded and stays in Recent.
    const snap = projectAttention(
      input({
        events: [
          idleEvent('T1', '2026-06-10T00:00:01.000Z'),
          idleEvent('T2', '2026-06-10T00:00:09.000Z'),
        ],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T2', spawnedBy: 'user:web' })],
      }),
    )
    expect(snap.ready).toHaveLength(1)
    expect(snap.ready[0].generation).toBe(sessionGenerationId('session_idle', 'proj', 's', 'T2'))
    expect(snap.recent.some((r) => r.generation === sessionGenerationId('session_idle', 'proj', 's', 'T1'))).toBe(true)
  })

  it('numeric tsMs is exposed and never an ISO string', () => {
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z')],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'user:web' })],
      }),
    )
    expect(typeof snap.ready[0].tsMs).toBe('number')
    expect(snap.ready[0].tsMs).toBe(Date.parse('2026-06-10T00:00:05.000Z'))
  })

  // F1 — Ready ("your turn") is gated on the session being CURRENTLY idle. A
  // session that idled then resumed (or is gone) must not show a stale handoff.
  it('idle event but live session now PROCESSING → not Ready (stale handoff), still in Recent', () => {
    // The idle event's generation key is the OLD idle edge (T1); the live session
    // has since moved on to processing (statusEnteredAt T2). The stale idle stays
    // in Recent only.
    const snap = projectAttention(
      input({
        events: [idleEvent('T1', '2026-06-10T00:00:05.000Z')],
        sessions: [sess({ name: 's', status: 'processing', statusEnteredAt: 'T2', spawnedBy: 'user:web' })],
      }),
    )
    expect(snap.ready).toHaveLength(0)
    expect(snap.recent.some((r) => r.type === 'session_idle' && r.generation === sessionGenerationId('session_idle', 'proj', 's', 'T1'))).toBe(true)
  })

  it('idle event and live session STILL idle → Ready', () => {
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z')],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'user:web' })],
      }),
    )
    expect(snap.ready).toHaveLength(1)
    expect(snap.ready[0].generation).toBe(sessionGenerationId('session_idle', 'proj', 's', 'T'))
  })

  it('idle event but session no longer in the live snapshot → not Ready, still in Recent', () => {
    const snap = projectAttention(
      input({
        events: [idleEvent('T', '2026-06-10T00:00:05.000Z')],
        sessions: [],
      }),
    )
    expect(snap.ready).toHaveLength(0)
    expect(snap.recent.some((r) => r.type === 'session_idle' && r.generation === sessionGenerationId('session_idle', 'proj', 's', 'T'))).toBe(true)
  })
})

// ── REVIEW: what is news, and when the row goes ─────────────────────────────

describe('REVIEW — one row for each session of the user', () => {
  const AT = (min: number) => `2026-06-10T10:${String(min).padStart(2, '0')}:00.000Z`
  const idle = (min: number, payload: { userAt?: string; notice?: string } = {}, name = 's') =>
    ev({ id: sessionGenerationId('session_idle', 'proj', name, AT(min)), ts: AT(min), kind: 'session_idle', sessionId: name, payload: { sessionName: name, ...payload } })
  const mine = (p: Partial<LiveSession>) => sess({ name: 's', status: 'idle', spawnedBy: 'user:web', ...p })
  const child = (p: Partial<LiveSession>) => sess({ name: 'c', status: 'processing', spawnedBy: 'agent', parentSession: 's', statusEnteredAt: AT(1), ...p })
  const rows = (partial: Partial<ProjectionInput>) =>
    projectAttention(input(partial)).ready.map((r) => [r.subject.kind === 'session' && r.subject.sessionName, r.title, new Date(r.tsMs).getUTCMinutes()])

  it('a finished task is only in Recent, and hides no row of its session', () => {
    const snap = projectAttention(input({
      events: [idle(1), ev({ id: 'd', ts: AT(2), kind: 'task_done', taskId: 't', payload: { taskId: 't', agents: ['s'] } })],
      sessions: [mine({ statusEnteredAt: AT(1) })],
    }))
    expect(snap.ready.map((r) => r.type)).toEqual(['session_idle'])
    expect(snap.recent.map((r) => r.type)).toEqual(['task_done'])
    expect(snap.global.count).toBe(1)
  })

  it('an answer stays while the session works on, until the user reads it or writes again', () => {
    const events = [idle(5, { userAt: AT(1) }), idle(8, { userAt: AT(1) })]
    const session = mine({ status: 'processing', statusEnteredAt: AT(9), userAt: AT(1) })
    expect(rows({ events, sessions: [session] })).toEqual([['s', 'Replied', 5]])
    expect(rows({ events, sessions: [{ ...session, userAt: AT(9) }] })).toEqual([])
    expect(rows({ events, sessions: [session], watermarks: { projectReadAt: {}, sessionReadAt: { 'proj::s': Date.parse(AT(6)) } } })).toEqual([])
  })

  it('the last text of the session takes the place of the answer when nothing below it works', () => {
    const events = [idle(5, { userAt: AT(1) }), idle(8, { userAt: AT(1) })]
    const session = mine({ statusEnteredAt: AT(8), userAt: AT(1) })
    expect(rows({ events, sessions: [session, child({})] })).toEqual([['s', 'Replied', 5]])
    expect(rows({ events, sessions: [session, child({ status: 'idle' })] })).toEqual([['s', 'Your turn', 8]])
  })

  it.each([
    ['works', 'processing'], ['starts', 'starting'], ['waits for an answer', 'blocked'],
  ] as const)('a session has no quiet row while one deep below it %s', (_, status) => {
    const sessions = [
      mine({ statusEnteredAt: AT(5) }), child({ status: 'idle' }),
      sess({ name: 'deep', project: 'other', status, spawnedBy: 'agent', parentSession: 'c', statusEnteredAt: AT(4) }),
    ]
    expect(rows({ events: [idle(5)], sessions })).toEqual([])
  })

  it.each([
    ['Which one do you want?', true], ['选哪一个？', true], ['Shall I go on? \n', true],
    ['All tests pass.', false], [`Why? ${'x'.repeat(250)}`, false],
  ])('text that ends with %j while an agent works: news %s', (notice, isNews) => {
    const got = rows({ events: [idle(5, { notice })], sessions: [mine({ statusEnteredAt: AT(5) }), child({})] })
    expect(got).toEqual(isNews ? [['s', 'Your turn', 5]] : [])
  })

  it('an unread row goes to Recent after three days, a block never', () => {
    const nowMs = Date.parse(AT(5)) + 3 * 24 * 60 * 60_000 + 1
    const partial = { events: [idle(5)], sessions: [mine({ statusEnteredAt: AT(5) }), mine({ name: 'b', status: 'blocked', statusEnteredAt: AT(5) })] }
    expect(projectAttention(input({ ...partial, nowMs: nowMs - 2 })).ready).toHaveLength(1)
    const late = projectAttention(input({ ...partial, nowMs }))
    expect(late.ready).toEqual([])
    expect(late.recent).toHaveLength(1)
    expect(late.needsYou).toHaveLength(1)
  })

  it('a session with an open block has one row, that of the block', () => {
    const snap = projectAttention(input({
      events: [idle(5, { userAt: AT(1) })],
      sessions: [mine({ status: 'blocked', blockReason: 'question', statusEnteredAt: AT(7), userAt: AT(1) })],
    }))
    expect([snap.needsYou.length, snap.ready.length, snap.global.count]).toEqual([1, 0, 1])
  })

  it('a new session does not get the answers of an old one with its name', () => {
    const events = [idle(5, { userAt: AT(1) })]
    expect(rows({ events, sessions: [mine({ status: 'processing', statusEnteredAt: AT(9) })] })).toEqual([])
  })

  it('rows go by project, the oldest wait first', () => {
    const at = (project: string, name: string, min: number) => sess({ project, name, status: 'blocked', statusEnteredAt: AT(min) })
    const snap = projectAttention(input({ sessions: [at('b', 'b9', 9), at('a', 'a5', 5), at('b', 'b2', 2), at('a', 'a3', 3)] }))
    expect(snap.needsYou.map((r) => r.subject.kind === 'session' && r.subject.sessionName)).toEqual(['b2', 'b9', 'a3', 'a5'])
  })
})

// ── Clear (spec §5.3) ────────────────────────────────────────────────────────

describe('clear — hides history but not open ACT / unacked REVIEW', () => {
  it('hides read/resolved/FYI history rows with tsMs ≤ recentClearedAt', () => {
    const snap = projectAttention(
      input({
        events: [ev({ id: 'old-idle', ts: '2026-06-10T00:00:01.000Z', kind: 'session_idle', sessionId: 's', payload: { sessionName: 's', owner: 'DELEGATED' } })],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'agent' })],
        watermarks: { projectReadAt: {}, sessionReadAt: {}, recentClearedAt: { proj: Date.parse('2026-06-10T00:00:05.000Z') } },
      }),
    )
    expect(snap.recent).toHaveLength(0)
  })

  it('does NOT hide an open ACT row even if cleared timestamp is later', () => {
    const snap = projectAttention(
      input({
        sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: '2026-06-10T00:00:01.000Z' })],
        watermarks: { projectReadAt: {}, sessionReadAt: {}, recentClearedAt: { proj: Date.parse('2026-06-10T01:00:00.000Z') } },
      }),
    )
    expect(snap.needsYou).toHaveLength(1)
  })

  it('does NOT hide an unacked REVIEW row even if cleared timestamp is later', () => {
    const snap = projectAttention(
      input({
        events: [ev({ id: sessionGenerationId('session_idle', 'proj', 's', 'T'), ts: '2026-06-10T00:00:09.000Z', kind: 'session_idle', sessionId: 's', payload: { sessionName: 's' } })],
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: 'T', spawnedBy: 'user:web' })],
        watermarks: { projectReadAt: {}, sessionReadAt: {}, recentClearedAt: { proj: Date.parse('2026-06-10T01:00:00.000Z') } },
      }),
    )
    expect(snap.ready).toHaveLength(1)
  })
})

// ── Badges / rollup precedence (spec §9) ─────────────────────────────────────

describe('badges — precedence red → orange → yellow', () => {
  it('project badge counts open ACT + unacked REVIEW; color = worst tier', () => {
    const snap = projectAttention(
      input({
        sessions: [
          sess({ name: 'c', status: 'crashed', statusEnteredAt: 'T1', exitCode: 1 }),
          sess({ name: 'b', status: 'blocked', statusEnteredAt: 'T1' }),
          sess({ name: 'i', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'user:web' }),
        ],
        events: [ev({ id: sessionGenerationId('session_idle', 'proj', 'i', 'T1'), ts: '2026-06-10T00:00:09.000Z', kind: 'session_idle', sessionId: 'i', payload: { sessionName: 'i' } })],
      }),
    )
    expect(snap.badgesByProject.proj.count).toBe(3)
    expect(snap.badgesByProject.proj.color).toBe('red')
    expect(snap.global).toEqual({ count: 3, color: 'red' })
  })

  it('orange beats yellow when no crash present', () => {
    const snap = projectAttention(
      input({ sessions: [sess({ name: 'b', status: 'blocked', statusEnteredAt: 'T1' })] }),
    )
    expect(snap.badgesByProject.proj.color).toBe('orange')
  })

  it('no actionable items → empty badges / zero global', () => {
    const snap = projectAttention(input({ sessions: [sess({ name: 'i', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'agent' })] }))
    expect(snap.global).toEqual({ count: 0, color: null })
    expect(Object.keys(snap.badgesByProject)).toHaveLength(0)
  })
})

// ── Badge subtree rollup to collapsed parents (spec §5.6) ────────────────────

describe('badges — actionable items roll up to ancestor sessions', () => {
  it('a collapsed child crash rolls up to its parent session badge', () => {
    // Parent is idle (no badge of its own); a child session crashed. The UI
    // shows the rollup badge only on the collapsed PARENT, reading
    // badgesBySession['proj::parent'] — so the child's critical must roll up.
    const snap = projectAttention(
      input({
        sessions: [
          sess({ name: 'parent', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'agent' }),
          sess({ name: 'child', status: 'crashed', statusEnteredAt: 'T1', exitCode: 1, parentSession: 'parent' }),
        ],
      }),
    )
    expect(snap.badgesBySession['proj::child']).toMatchObject({ count: 1, color: 'red' })
    expect(snap.badgesBySession['proj::parent']).toMatchObject({ count: 1, color: 'red' })
  })

  it('rolls up the whole ancestor chain (grandparent gets the badge too)', () => {
    const snap = projectAttention(
      input({
        sessions: [
          sess({ name: 'gp', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'agent' }),
          sess({ name: 'parent', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'agent', parentSession: 'gp' }),
          sess({ name: 'child', status: 'blocked', statusEnteredAt: 'T1', parentSession: 'parent' }),
        ],
      }),
    )
    expect(snap.badgesBySession['proj::child']).toMatchObject({ count: 1, color: 'orange' })
    expect(snap.badgesBySession['proj::parent']).toMatchObject({ count: 1, color: 'orange' })
    expect(snap.badgesBySession['proj::gp']).toMatchObject({ count: 1, color: 'orange' })
  })

  it('a child of another project rolls up to its parent and counts in its own project only', () => {
    const snap = projectAttention(
      input({
        sessions: [
          sess({ name: 'parent', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'agent' }),
          sess({ name: 'child', project: 'other', status: 'crashed', statusEnteredAt: 'T1', exitCode: 1, parentSession: 'parent' }),
        ],
      }),
    )
    expect(Object.keys(snap.badgesBySession).sort()).toEqual(['other::child', 'proj::parent'])
    expect(Object.keys(snap.badgesByProject)).toEqual(['other'])
    expect(snap.global.count).toBe(1)
  })

  it('a multi-agent task does not double-count a shared ancestor', () => {
    // Two bound agents share the same parent; the single task item must add the
    // parent exactly once (dedupe keys per item), and the project badge counts
    // the item once.
    const snap = projectAttention(
      input({
        sessions: [
          sess({ name: 'parent', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'agent' }),
          sess({ name: 'a', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'agent', parentSession: 'parent' }),
          sess({ name: 'b', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'agent', parentSession: 'parent' }),
        ],
        tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: 'T1', agents: ['a', 'b'] })],
      }),
    )
    expect(snap.badgesBySession['proj::a']).toMatchObject({ count: 1 })
    expect(snap.badgesBySession['proj::b']).toMatchObject({ count: 1 })
    // Parent counted once for the one task item, not twice for its two agents.
    expect(snap.badgesBySession['proj::parent'].count).toBe(1)
    expect(snap.badgesByProject.proj.count).toBe(1)
  })
})

// ── Boot reconciliation helper ───────────────────────────────────────────────

describe('openAndReviewGenerations — boot reconciliation surface', () => {
  it('enumerates open ACT + current REVIEW generations from the live snapshot', () => {
    const gens = openAndReviewGenerations(
      input({
        sessions: [
          sess({ name: 'c', status: 'crashed', statusEnteredAt: 'Tc', exitCode: 2 }),
          sess({ name: 'i', status: 'idle', statusEnteredAt: 'Ti', spawnedBy: 'user:web', notice: 'Done.' }),
        ],
        tasks: [
          task({ id: 'd', state: 'done', stateEnteredAt: 'Td', agents: ['x'] }),
          task({ id: 'bl', state: 'blocked', stateEnteredAt: 'Tb' }),
        ],
      }),
    )
    const byGen = new Map(gens.map((g) => [g.generation, g]))
    expect(byGen.has('session_crashed:proj::c:Tc')).toBe(true)
    expect(byGen.has('session_idle:proj::i:Ti')).toBe(true)
    expect(byGen.has('task_done:proj::d:Td')).toBe(true)
    expect(byGen.has('task_blocked:proj::bl:Tb')).toBe(true)
    expect(byGen.get('session_crashed:proj::c:Tc')?.meta.exitCode).toBe(2)
  })

  it('skips interrupt-derived idle sessions during boot reconciliation', () => {
    const gens = openAndReviewGenerations(
      input({
        sessions: [
          sess({ name: 'i', status: 'idle', statusEnteredAt: 'Ti', spawnedBy: 'user:web', idleReason: 'interrupted' }),
        ],
      }),
    )

    expect(gens.some((g) => g.type === 'session_idle')).toBe(false)
  })
})

// ── Line-2 notice content (notif-content T2) ────────────────────────────────

describe('line-2 notice — content over location template', () => {
  it('blocked session message = the live notice', () => {
    const snap = projectAttention(
      input({ sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: 'T1', blockReason: 'question', notice: 'Ship v1 or wait?' })] }),
    )
    expect(snap.needsYou[0].message).toBe('Ship v1 or wait?')
  })

  it('blocked session with no notice → empty content (no location filler)', () => {
    const snap = projectAttention(
      input({ sessions: [sess({ name: 's', status: 'blocked', statusEnteredAt: 'T1', blockReason: 'permission' })] }),
    )
    expect(snap.needsYou[0].message).toBe('')
  })

  it('crashed session ignores a stray notice → empty content (exit code is in the title)', () => {
    const snap = projectAttention(
      input({ sessions: [sess({ name: 'w', status: 'crashed', statusEnteredAt: 'T2', exitCode: 1, notice: 'leftover' })] }),
    )
    expect(snap.needsYou[0].message).toBe('')
  })

  it('task_blocked message = the live task notice (title)', () => {
    const snap = projectAttention(
      input({ tasks: [task({ id: 'uxr', state: 'blocked', stateEnteredAt: 'T1', notice: 'User research synthesis' })] }),
    )
    expect(snap.needsYou[0].message).toBe('User research synthesis')
  })

  it('untitled task renders its id (runtime sets notice = id, not the location template)', () => {
    const snap = projectAttention(
      input({ tasks: [task({ id: 'T3', state: 'blocked', stateEnteredAt: 'T1', notice: 'T3' })] }),
    )
    expect(snap.needsYou[0].message).toBe('T3')
  })

  it('idle REVIEW message = the event-payload notice', () => {
    const enteredAt = 'T5'
    const gen = sessionGenerationId('session_idle', 'proj', 's', enteredAt)
    const snap = projectAttention(
      input({
        sessions: [sess({ name: 's', status: 'idle', statusEnteredAt: enteredAt, spawnedBy: 'user:web' })],
        events: [ev({ kind: 'session_idle', id: gen, sessionId: 's', ts: '2026-06-19T11:00:00.000Z', payload: { sessionName: 's', notice: 'All set — every test passes.' } })],
      }),
    )
    expect(snap.ready[0].message).toBe('All set — every test passes.')
  })

  it('history row reads notice from the payload (past-tense ACT)', () => {
    const snap = projectAttention(
      input({
        sessions: [], // session gone → the blocked condition is not live → falls to Recent
        events: [ev({ kind: 'session_blocked', id: 'session_blocked:proj::s:T1', sessionId: 's', ts: '2026-06-10T00:00:00.000Z', payload: { sessionName: 's', blockReason: 'question', notice: 'Which migration path?' } })],
      }),
    )
    const row = snap.recent.find((r) => r.generation === 'session_blocked:proj::s:T1')
    expect(row?.title).toBe('Had a question') // past tense
    expect(row?.message).toBe('Which migration path?')
  })

  it('crashed history row has empty content (exit code is in the title)', () => {
    const snap = projectAttention(
      input({
        events: [ev({ kind: 'session_crashed', id: 'session_crashed:proj::w:T1', sessionId: 'w', ts: '2026-06-10T00:00:00.000Z', payload: { sessionName: 'w', exitCode: 2, notice: 'ignore me' } })],
      }),
    )
    const row = snap.recent.find((r) => r.generation === 'session_crashed:proj::w:T1')
    expect(row?.message).toBe('')
  })

  it('openAndReviewGenerations carries notice, keyed by project::name (no cross-project leak)', () => {
    // Two projects share the session name "s": idle in a, blocked in b. A name-only
    // lookup would hand b's generation a's meta. The project::name index must not.
    const gens = openAndReviewGenerations(
      input({
        sessions: [
          sess({ project: 'a', name: 's', status: 'idle', statusEnteredAt: 'T1', spawnedBy: 'user:web', notice: 'A idle notice' }),
          sess({ project: 'b', name: 's', status: 'blocked', statusEnteredAt: 'T2', blockReason: 'question', notice: 'B blocked notice' }),
        ],
      }),
    )
    const bBlocked = gens.find((g) => g.generation === 'session_blocked:b::s:T2')
    expect(bBlocked?.meta.notice).toBe('B blocked notice')
    expect(bBlocked?.meta.blockReason).toBe('question')
  })
})

describe('the task of a session', () => {
  const task = 'Fix the total'
  const at = '2026-06-10T11:00:00.000Z'
  const waits = sess({ name: 'made', status: 'blocked', statusEnteredAt: at, blockReason: 'permission', task })
  const old = ev({ kind: 'session_idle', id: 'old', sessionId: 'made', payload: { sessionName: 'made' } })

  it('is in each row of the session, beside its name', () => {
    const snap = projectAttention(input({ sessions: [waits, sess({ name: 'given', status: 'blocked', statusEnteredAt: at })], events: [old] }))
    expect(snap.needsYou.map(({ subject }) => subject)).toEqual([
      { kind: 'session', project: 'proj', sessionName: 'made', task }, { kind: 'session', project: 'proj', sessionName: 'given' },
    ])
    expect(snap.recent.map(({ subject }) => subject)).toEqual([{ kind: 'session', project: 'proj', sessionName: 'made', task }])
  })

  it('is cut, because a push has no room for a long one', () => {
    const { needsYou: [row] } = projectAttention(input({ sessions: [{ ...waits, task: '修'.repeat(1000) }] }))
    expect(row!.subject).toMatchObject({ task: `${'修'.repeat(99)}…` })
  })
})
