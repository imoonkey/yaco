import { loadProjects } from './projects'
import { fetchAllSessionsFromCli, type AgentSession } from './agent'
import { emitRefresh } from './notify'
import { restoreIfLost } from './session-restorer'

const IDLE_RECONCILE_INTERVAL = 60_000
const PROCESSING_RECONCILE_INTERVAL = 8_000

const isChanging = (s: AgentSession): boolean =>
  s.status === 'processing' || s.status === 'starting' || (s.status === 'blocked' && !s.blockReason)

let reconcileTimer: ReturnType<typeof setTimeout> | null = null
let isResting = false
let hasChanged = false
let lastSessionSnapshot = ''

export function startSessionReconciler(): void {
  void reconcile()
}

export function stopSessionReconciler(): void {
  if (reconcileTimer) { clearTimeout(reconcileTimer); reconcileTimer = null }
}

function schedule(delay: number): void {
  isResting = delay === IDLE_RECONCILE_INTERVAL
  reconcileTimer = setTimeout(reconcile, delay)
}

/** A turn can start and be stopped, or fail, inside one long pause. */
export function endReconcilerRest(): void {
  hasChanged = true
  if (!isResting || !reconcileTimer) return
  clearTimeout(reconcileTimer)
  schedule(PROCESSING_RECONCILE_INTERVAL)
}

async function reconcile(): Promise<void> {
  isResting = false
  hasChanged = false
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
    void restoreIfLost()
  } catch (err) {
    console.error('[session-reconciler] reconcile failed:', err)
  } finally {
    schedule(hasChanged ? PROCESSING_RECONCILE_INTERVAL : nextDelay)
  }
}
