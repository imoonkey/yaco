// `dataTransfer` is unreadable during `dragover`, so the identity of the pane is here. A payload
// that stays after a drag makes the next `dragover` look like a pane drag: clear it in every end.
import { useSyncExternalStore } from 'react'
import type { PanelId } from './context'
import type { GroupTabKind } from '../hooks/workspaceTypes'

export const PANE_MIME = 'application/yaco-pane'

export type DragPayload =
  | { kind: 'tab'; fromGroupId: string; instanceId: string; tabKind: GroupTabKind }
  | { kind: 'group'; groupId: string }
  | { kind: 'dock'; instanceId: string; panel: PanelId }

let payload: DragPayload | null = null
const listeners = new Set<() => void>()
let notifyScheduled = false

function getPayload(): DragPayload | null {
  return payload
}

// One frame later: any synchronous render from inside `dragstart`, also of a drop target, makes
// Chrome abort the drag, with no `dragend`. `peek()` is current at once.
function scheduleNotify() {
  if (notifyScheduled) return
  notifyScheduled = true
  const run = () => {
    notifyScheduled = false
    for (const notify of listeners) notify()
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
  else run()
}

function setPayload(next: DragPayload | null) {
  if (payload === next) return
  payload = next
  scheduleNotify()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function start(e: React.DragEvent, next: DragPayload) {
  // The file tree has the HTML5Backend of react-dnd, whose `dragstart` listener on the window
  // cancels each native drag that is not its own.
  e.stopPropagation()
  if (e.dataTransfer) {
    e.dataTransfer.setData(PANE_MIME, next.kind)
    e.dataTransfer.effectAllowed = 'move'
  }
  setPayload(next)
}

function clear() {
  setPayload(null)
}

/** A drop target must check this and `peek()`. Drags of the lists carry only text/plain. */
export function isPaneDrag(e: React.DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(PANE_MIME)
}

// A drop outside the workspace or an unmount gives no `onDragEnd` at the source.
if (typeof window !== 'undefined') {
  window.addEventListener('dragend', clear)
  window.addEventListener('drop', clear)
}

export type WorkspaceDrag = {
  payload: DragPayload | null
  /** For event handlers: the snapshot can be old at the drop. */
  peek: () => DragPayload | null
  start: (e: React.DragEvent, payload: DragPayload) => void
  clear: () => void
}

/** For a drag SOURCE: it must not subscribe, because its own render aborts the drag
 * (`scheduleNotify`). */
export function useDragControls(): Omit<WorkspaceDrag, 'payload'> {
  return { peek: getPayload, start, clear }
}

/** For a drop target only, never for a drag source. */
export function useDrag(): WorkspaceDrag {
  const snapshot = useSyncExternalStore(subscribe, getPayload, getPayload)
  return { payload: snapshot, peek: getPayload, start, clear }
}
