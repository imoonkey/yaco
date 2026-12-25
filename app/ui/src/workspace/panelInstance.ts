import { createContext, useContext } from 'react'
import type { PanelId, SplitSide } from './context'
import type { FocusedPane } from '../hooks/workspaceTypes'

/** False for a body that stays mounted out of sight (`groupBodies`). */
export type PanelInstance = { type: PanelId; instanceId: string; visible: boolean; parked?: Parked }

/** A terminal that stays attached for some time after its tab went. No binding has its session. */
export type Parked = { session: string; end: () => void }

const PanelInstanceContext = createContext<PanelInstance | null>(null)
export const PanelInstanceProvider = PanelInstanceContext.Provider

export function usePanelInstance(): PanelInstance | null {
  return useContext(PanelInstanceContext)
}

export function splitSideFromGeometry(width: number, height: number): SplitSide {
  return width >= height ? 'right' : 'below'
}

export function orthogonalSide(side: SplitSide): SplitSide {
  return side === 'right' ? 'below' : side === 'below' ? 'right' : side === 'left' ? 'above' : 'left'
}

export type PaneMarker = { focused: boolean; active: boolean }

const NO_MARKER: PaneMarker = { focused: false, active: false }

/** No dim marker when the type has only one instance. */
export function paneMarker(
  type: PanelId,
  instanceId: string,
  focusedPane: FocusedPane,
  activeEditorId: string,
  activeTerminalId: string | null,
  editorCount: number,
  terminalCount: number,
): PaneMarker {
  if (type !== 'editor' && type !== 'terminal') return NO_MARKER
  const focused = focusedPane.kind === type && focusedPane.instanceId === instanceId
  const activeId = type === 'editor' ? activeEditorId : activeTerminalId
  const count = type === 'editor' ? editorCount : terminalCount
  const active = !focused && activeId === instanceId && count > 1
  return { focused, active }
}
