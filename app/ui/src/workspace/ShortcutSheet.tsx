import { DialogShell } from '../components/DialogShell'
import { KEYS } from '../lib/keys'

type Shortcut = { readonly keys: string; readonly label: string }
type Group = { readonly title: string; readonly shortcuts: readonly Shortcut[] }

const GROUPS: readonly Group[] = [
  {
    title: 'Global',
    shortcuts: [
      { keys: KEYS.project, label: 'Switch project' },
      { keys: KEYS.session, label: 'Switch session' },
      { keys: KEYS.nextWaiting, label: 'Next session that needs you' },
      { keys: KEYS.cycleSession, label: 'Prev / next session' },
      { keys: KEYS.cycleTab, label: 'Prev / next editor tab' },
      { keys: KEYS.shortcuts, label: 'Shortcut cheatsheet' },
    ],
  },
  {
    title: 'Workspace',
    shortcuts: [
      { keys: KEYS.quickOpen, label: 'Quick open' },
      { keys: KEYS.textSearch, label: 'Search all files' },
      { keys: KEYS.leftSidebar, label: 'Toggle left sidebar' },
      { keys: KEYS.rightPanel, label: 'Toggle right panel' },
      { keys: KEYS.tasks, label: 'Toggle tasks' },
      { keys: KEYS.agentView, label: 'Switch chat / terminal' },
      { keys: KEYS.split, label: 'Split focused group' },
      { keys: KEYS.splitOther, label: 'Split on other axis' },
      { keys: KEYS.cycleGroup, label: 'Prev / next group' },
      { keys: KEYS.close, label: 'Close focused tab / group' },
      { keys: KEYS.editorView, label: 'Cycle editor view' },
      { keys: KEYS.voice, label: 'Record voice' },
    ],
  },
  {
    title: 'Editor',
    shortcuts: [
      { keys: KEYS.save, label: 'Save' },
      { keys: KEYS.find, label: 'Find' },
    ],
  },
  {
    title: 'Chat',
    shortcuts: [
      { keys: KEYS.find, label: 'Find in this chat, twice for that of the browser' },
    ],
  },
  {
    title: 'Explorer',
    shortcuts: [
      { keys: KEYS.openToSide, label: 'Open selected file to side' },
      { keys: KEYS.copyPath, label: 'Copy selected path' },
      { keys: KEYS.rename, label: 'Rename selected file' },
      { keys: KEYS.open, label: 'Open selected file' },
      { keys: KEYS.remove, label: 'Delete selected files' },
    ],
  },
  {
    title: 'Task Graph',
    shortcuts: [
      { keys: KEYS.searchTasks, label: 'Search tasks' },
      { keys: KEYS.collapseTask, label: 'Collapse / expand selected' },
      { keys: KEYS.collapseAllTasks, label: 'Collapse all' },
      { keys: KEYS.expandAllTasks, label: 'Expand all' },
      { keys: KEYS.nextTask, label: 'Next / previous task' },
      { keys: KEYS.navigateTasks, label: 'Navigate' },
      { keys: KEYS.endTasks, label: 'First / last task' },
      { keys: KEYS.escape, label: 'Deselect' },
    ],
  },
  {
    title: 'Terminal',
    shortcuts: [
      { keys: KEYS.copyTerminal, label: 'Copy selected text' },
    ],
  },
]

export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  return (
    <DialogShell onClose={onClose} className="rounded-lg p-6 w-full max-w-2xl max-h-[82vh] overflow-y-auto">
      <h2
        className="text-ui-2xl font-semibold mb-4"
        style={{ color: 'var(--sol-text-dark)', fontFamily: 'var(--font-ui)' }}
      >
        Keyboard Shortcuts
      </h2>
      <div className="flex flex-col gap-5">
        {GROUPS.map((group) => (
          <section key={group.title}>
            <h3
              className="text-ui-md font-semibold uppercase tracking-wide mb-2"
              style={{ color: 'var(--sol-text)' }}
            >
              {group.title}
            </h3>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1">
              {group.shortcuts.map((s) => (
                <div key={s.label} className="flex items-center justify-between gap-2 py-0.5">
                  <span className="text-ui-xl" style={{ color: 'var(--sol-text)' }}>
                    {s.label}
                  </span>
                  <kbd className="kbd">
                    {s.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </DialogShell>
  )
}
