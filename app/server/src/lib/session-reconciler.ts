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
  void reconcile()
}

export function stopSessionReconciler(): void {
  if (reconcileTimer) { clearTimeout(reconcileTimer); reconcileTimer = null }
}

/** The one read that also repairs state files, through the CLI. A refresh goes out only when the
 * list changed, for a watcher event that was missed. */
async function reconcile(): Promise<void> {
  let nextDelay = IDLE_RECONCILE_INTERVAL

  try {
    const projects = await loadProjects()
    const allSessions = await fetchAllSessionsFromCli(projects)
    if (allSessions.some(isChanging)) nextDelay = PROCESSING_RECONCILE_INTERVAL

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
