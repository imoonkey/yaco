import type { ReactNode } from 'react'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { isFileTab } from '../hooks/workspaceTypes'
import { writeTextToClipboard } from '../lib/clipboard'
import { Menu, MenuItem } from '../components/Menu'
import { useContextMenu } from '../components/useContextMenu'

function CopyPathMenu({ path, rootPath }: { path: string; rootPath: string }) {
  const menu = useContextMenu()

  const copy = async (text: string) => {
    menu.close()
    if (await writeTextToClipboard(text)) toast.success(`Copied ${text}`)
    else toast.error('Copy failed')
  }

  return (
    <>
      <button
        type="button"
        title="Copy Relative Path (right-click for more)"
        aria-label="Copy Relative Path"
        aria-haspopup="menu"
        className="touch-reach pointer-coarse:after:-inset-x-2! ml-2 shrink-0 inline-flex items-center justify-center rounded"
        style={{ width: 20, height: 20, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--sol-text)' }}
        onClick={() => void copy(path)}
        {...menu.bind()}
      >
        <Copy size={13} aria-hidden="true" />
      </button>
      {menu.position && (
        <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
          <MenuItem label="Copy Relative Path" onClick={() => void copy(path)} />
          <MenuItem label="Copy Absolute Path" onClick={() => void copy(`${rootPath}/${path}`)} />
        </Menu>
      )}
    </>
  )
}

export function WorkspaceBreadcrumbs({
  activeTab,
  rootPath,
  onNavigateDir,
  contents,
}: {
  activeTab: string | null
  rootPath: string
  onNavigateDir: (dirPath: string) => void
  contents?: ReactNode
}) {
  if (!isFileTab(activeTab)) return null

  const segments = activeTab.split('/')
  const dirSegments = segments.slice(0, -1)
  const fileName = segments[segments.length - 1]

  return (
    <div
      className="flex items-center px-3 shrink-0 overflow-x-auto overflow-y-hidden"
      style={{ height: 28, fontSize: 'var(--text-ui-md)', color: 'var(--sol-text)', backgroundColor: 'var(--sol-editor-bg)', borderBottom: '1px solid var(--sol-border)' }}
    >
      {dirSegments.map((seg, i) => {
        const dirPath = segments.slice(0, i + 1).join('/')
        return (
          <span key={dirPath} className="flex items-center shrink-0">
            <span
              className="cursor-pointer"
              style={{ color: 'var(--sol-text)', transition: 'color 120ms cubic-bezier(0.2, 0, 0, 1)' }}
              onMouseEnter={e => (e.currentTarget.style.color = 'var(--sol-blue)')}
              onMouseLeave={e => (e.currentTarget.style.color = 'var(--sol-text)')}
              onClick={() => onNavigateDir(dirPath)}
            >
              {seg}
            </span>
            <span className="mx-1" style={{ color: 'var(--sol-text)' }}>›</span>
          </span>
        )
      })}
      <span className="shrink-0" style={{ color: 'var(--sol-text-dark)' }}>{fileName}</span>
      <CopyPathMenu path={activeTab} rootPath={rootPath} />
      {contents}
    </div>
  )
}
