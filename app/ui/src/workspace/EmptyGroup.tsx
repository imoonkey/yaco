import { FileSearch, ListTree, Search } from 'lucide-react'
import { useWorkspaceCommands } from './context'
import { META } from './keyLabels'

/** What to do in a group without a tab. */
export function EmptyGroup({ groupId }: { groupId: string }) {
  const { actions, setActiveGroup, toggleTasks } = useWorkspaceCommands()
  const starts = [
    { Icon: Search, label: 'Open a file', keys: `${META} P`, run: () => actions.setShowSearch(true) },
    { Icon: FileSearch, label: 'Search all files', keys: `${META} ⇧ F`, run: () => actions.updateLayout({ showTextSearch: true, showSidebar: true, showExplorer: true }) },
    { Icon: ListTree, label: 'Show the tasks', keys: `${META} ⇧ T`, run: toggleTasks },
  ]
  return (
    <div className="flex-1 min-h-0 overflow-hidden flex flex-col items-center justify-center" style={{ background: 'var(--sol-editor-bg)' }} onClick={() => setActiveGroup(groupId)}>
      <div className="w-[240px] max-w-full">
        <p className="px-2 pb-2 text-ui-md" style={{ color: 'var(--sol-text)' }}>Choose a session, or</p>
        {starts.map(({ Icon, label, keys, run }) => (
          <button key={label} type="button" onClick={() => { setActiveGroup(groupId); run() }} className="list-row w-full h-7 px-2 flex items-center gap-2 text-ui-md font-medium" style={{ color: 'var(--sol-text)' }}>
            <Icon size={14} aria-hidden="true" />
            <span className="flex-1 min-w-0 truncate text-left">{label}</span>
            <kbd className="kbd">{keys}</kbd>
          </button>
        ))}
      </div>
    </div>
  )
}
