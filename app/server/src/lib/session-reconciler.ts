import { loadProjects } from './projects'
import { fetchAllSessionsFromCli, type AgentSession } from './agent'
import { emitRefresh } from './notify'

const IDLE_RECONCILE_INTERVAL = 60_000
const PROCESSING_RECONCILE_INTERVAL = 8_000

/** Its status can change with no hook to tell. A block without a reason is a startup screen. */
const isChanging = (s: AgentSession): boolean =>
  s.status === 'processing' || s.status === 'starting' || (s.status === 'blocked' && !s.blockReason)

let reconcileTimer: ReturnType<typeof setTimeout> | null = null
let lastSessionSnapshot = ''

export function startSessionReconciler(): void {
  // Run first reconcile immediately to populate the snapshot cache, then schedule
  // recurring. Intentionally not awaited — runs in background.
  void reconcile()
}

export function stopSessionReconciler(): void {
  if (reconcileTimer) { clearTimeout(reconcileTimer); reconcileTimer = null }
}

/** 60s liveness GC + safety net. `fetchAllSessionsFromCli` is the app's single
 *  mutation point: `--reconcile` GCs confirmed-dead tombstones (crash-safe — a
 *  `crashed` tombstone is preserved), cleans orphan breadcrumbs, and persists
 *  stale-status corrections. We then emit a `sessions` refresh iff the snapshot
 *  drifted, covering any missed fs-watch event. */
async function reconcile(): Promise<void> {
  let nextDelay = IDLE_RECONCILE_INTERVAL

  try {
    const projects = await loadProjects()
    const allSessions = await fetchAllSessionsFromCli(projects)
    if (allSessions.some(isChanging)) nextDelay = PROCESSING_RECONCILE_INTERVAL

    // Emit refresh only if the snapshot drifted (covers missed watcher events).
    const snapshot = JSON.stringify(allSessions)
    if (snapshot !== lastSessionSnapshot) {
      lastSessionSnapshot = snapshot
      emitRefresh('sessions')
    }
  } catch (err) {
    console.error('[session-reconciler] reconcile failed:', err)
  } finally {
    reconcileTimer = setTimeout(reconcile, nextDelay)
  }
}
