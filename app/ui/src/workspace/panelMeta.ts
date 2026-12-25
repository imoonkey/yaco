// No component here: the layout logic reads the minimum sizes, and `panelRegistry` imports panels
// that import that logic (a cycle).
import type { PanelId, WorkspaceEnv } from './context'

export type MobileDock = 'browse' | 'editor' | 'tasks' | 'terminal'

export type PanelChrome = 'framed' | 'unframed'

export type PanelMinSize = { width: number; height: number }

// Only from the slow env, not from the selection. A title from live data goes through `useHeader`.
export type PanelTitleContext = { env: WorkspaceEnv }

export type PanelTitle = string | ((ctx: PanelTitleContext) => string)

export type PanelMeta = {
  id: PanelId
  title: PanelTitle
  chrome: PanelChrome
  mobileDock: MobileDock
  mobileOrder: number
  minSize: PanelMinSize
}

export const PANEL_META: Record<PanelId, PanelMeta> = {
  projects: { id: 'projects', title: 'Projects', chrome: 'framed', mobileDock: 'browse', mobileOrder: 0, minSize: { width: 160, height: 60 } },
  files: { id: 'files', title: ({ env }) => env.project.name || 'Explorer', chrome: 'framed', mobileDock: 'browse', mobileOrder: 2, minSize: { width: 180, height: 80 } },
  changes: { id: 'changes', title: 'Changes', chrome: 'framed', mobileDock: 'browse', mobileOrder: 3, minSize: { width: 140, height: 50 } },
  sessions: { id: 'sessions', title: 'Sessions', chrome: 'framed', mobileDock: 'browse', mobileOrder: 1, minSize: { width: 250, height: 50 } },
  editor: { id: 'editor', title: 'Editor', chrome: 'unframed', mobileDock: 'editor', mobileOrder: 0, minSize: { width: 320, height: 200 } },
  terminal: { id: 'terminal', title: 'Terminal', chrome: 'unframed', mobileDock: 'terminal', mobileOrder: 0, minSize: { width: 280, height: 120 } },
  tasks: { id: 'tasks', title: 'Tasks', chrome: 'unframed', mobileDock: 'tasks', mobileOrder: 0, minSize: { width: 360, height: 240 } },
}

// By string: an old layout can hold an id that no panel has.
const META_BY_ID: ReadonlyMap<string, PanelMeta> = new Map(
  Object.values(PANEL_META).map((meta) => [meta.id, meta]),
)

export function getPanelMeta(id: unknown): PanelMeta | undefined {
  return typeof id === 'string' ? META_BY_ID.get(id) : undefined
}

export function mobileDockPanels(dock: MobileDock): PanelId[] {
  return Object.values(PANEL_META)
    .filter((meta) => meta.mobileDock === dock)
    .sort((a, b) => a.mobileOrder - b.mobileOrder)
    .map((meta) => meta.id)
}

export function resolvePanelTitle(title: PanelTitle, env: WorkspaceEnv): string {
  return typeof title === 'function' ? title({ env }) : title
}
