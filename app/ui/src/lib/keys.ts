const isMac = navigator.platform.startsWith('Mac')
const META = isMac ? '⌘' : 'Meta'
const MOD = isMac ? '⌘' : 'Ctrl'
const CTRL = isMac ? '⌃' : 'Ctrl'

export const projectKeys = (n: number | string) => `${META} ${n}`
export const sessionKeys = (n: number | string) => `${META} ${CTRL} ${n}`

export const KEYS = {
  project: projectKeys('1–9'),
  session: sessionKeys('1–9'),
  nextWaiting: sessionKeys(0),
  cycleSession: `${META} ${CTRL} ↑ / ↓`,
  cycleTab: `${META} ${CTRL} ← / →`,
  shortcuts: '?',
  quickOpen: `${META} P`,
  textSearch: `${META} ⇧ F`,
  leftSidebar: `${META} B`,
  rightPanel: `${META} ⇧ B`,
  tasks: `${META} ⇧ T`,
  agentView: `${META} J`,
  split: `${META} \\`,
  splitOther: `${META} K ${META} \\`,
  cycleGroup: `${META} K ${META} ← / →`,
  close: `${META} W`,
  editorView: `${META} ⇧ V`,
  voice: 'F5 / Ctrl ⇧ V',
  save: `${MOD} S`,
  find: `${MOD} F`,
  openToSide: `${META} ⏎`,
  copyPath: `${META} C`,
  rename: 'F2 / ⏎',
  open: 'Space',
  remove: isMac ? '⌘ ⌫' : 'Delete',
  searchTasks: '/',
  collapseTask: 'c',
  collapseAllTasks: '⇧ C',
  expandAllTasks: '⇧ E',
  nextTask: 'Tab / ⇧ Tab',
  navigateTasks: '← → ↑ ↓',
  endTasks: 'Home / End',
  escape: 'Escape',
  copyTerminal: isMac ? '⌘ C' : 'Ctrl ⇧ C',
} as const

export const withKeys = (label: string, keys: string) => `${label} (${keys})`
