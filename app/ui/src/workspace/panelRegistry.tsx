import type { ComponentType, ReactNode } from 'react'
import type { PanelMeta } from './panelMeta'
import { projectsPanelDef } from './panels/ProjectsPanel'
import { filesPanelDef } from './panels/FilesPanel'
import { changesPanelDef } from './panels/ChangesPanel'
import { sessionsPanelDef } from './panels/SessionsPanel'
import { editorPanelDef } from './panels/EditorPanel'
import { terminalPanelDef } from './panels/TerminalPanel'
import { taskGraphPanelDef } from './panels/TaskGraphPanel'

export type PanelHeaderSlots = {
  title?: string
  actions?: ReactNode
  badge?: number
  stats?: ReactNode
}

// A hook, so that it runs inside the providers and can read their contexts.
export type PanelHeaderHook = () => PanelHeaderSlots

export type PanelDefinition = PanelMeta & {
  Component: ComponentType
  useHeader?: PanelHeaderHook
}

const PANEL_DEFINITIONS: readonly PanelDefinition[] = [
  projectsPanelDef,
  filesPanelDef,
  changesPanelDef,
  sessionsPanelDef,
  editorPanelDef,
  terminalPanelDef,
  taskGraphPanelDef,
]

// By string: an old layout can hold an id that no panel has.
const REGISTRY: ReadonlyMap<string, PanelDefinition> = new Map(
  PANEL_DEFINITIONS.map((def) => [def.id, def]),
)

export function getPanelDefinition(id: unknown): PanelDefinition | undefined {
  return typeof id === 'string' ? REGISTRY.get(id) : undefined
}
