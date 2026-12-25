import { TableOfContents } from 'lucide-react'
import { Menu, MenuItem } from '../components/Menu'
import { useContextMenu } from '../components/useContextMenu'
import { readMarkdown, type Heading } from './markdown'

const INDENT = 12

/** The headings of a document. They are read only when the list opens. */
export function ContentsMenu({ content, onSelect }: { content: string; onSelect: (heading: Heading) => void }) {
  const menu = useContextMenu()
  const headings = menu.position ? readMarkdown(content).headings : []
  const top = Math.min(...headings.map(({ depth }) => depth))

  return (
    <>
      <button
        type="button"
        title="Contents"
        aria-label="Contents"
        aria-haspopup="menu"
        className="touch-reach ml-1 shrink-0 inline-flex items-center justify-center rounded cursor-pointer"
        style={{ width: 20, height: 20, color: 'var(--sol-text)' }}
        onClick={menu.openFromTrigger}
      >
        <TableOfContents size={14} aria-hidden="true" />
      </button>
      {menu.position && (
        <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
          <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: '60dvh', maxWidth: 'min(420px, calc(100vw - 24px))' }}>
            {headings.length === 0 && <div className="px-2 py-1" style={{ color: 'var(--sol-text-faint)' }}>No headings</div>}
            {headings.map(heading => (
              <MenuItem
                key={heading.id}
                label={<span className="truncate" style={{ paddingLeft: (heading.depth - top) * INDENT }}>{heading.text}</span>}
                onClick={() => { menu.close(); onSelect(heading) }}
              />
            ))}
          </div>
        </Menu>
      )}
    </>
  )
}
