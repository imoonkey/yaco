import { memo, useEffect, useState } from 'react'
import { Folder, FolderOpen } from 'lucide-react'
import { getIcon, loadMoreIcons } from '../lib/setiIcons'

// --- Seti color name to hex (VS Code Seti icon theme, light background) ---
const SETI_COLORS: Record<string, string> = {
  blue: '#498ba7', grey: '#808080', 'grey-light': '#808080',
  'medium-blue': '#498ba7', 'dark-blue': '#2d5f7b',
  red: '#cc3e44', 'light-red': '#cc3e44',
  green: '#7fae42', 'medium-green': '#6a9e37',
  orange: '#cc6d2e', yellow: '#b7b73b', purple: '#9068b0',
  pink: '#c54b7b', white: '#808080', ignore: '#808080',
}

const htmlCache = new Map<string, string>()

/** The markup of the icon, and if it is the final one. */
function iconHtml(name: string): { html: string; complete: boolean } {
  const cached = htmlCache.get(name)
  if (cached) return { html: cached, complete: true }
  const { svg, color, complete } = getIcon(name)
  const fill = SETI_COLORS[color] || 'var(--sol-muted)'
  const html = svg.replace('<svg ', `<svg width="16" height="16" style="fill:${fill}" `)
  if (complete) htmlCache.set(name, html)
  return { html, complete }
}

// --- Icons (shared with Workspace) ---
// Memoized on their primitive props: the file tree re-renders on every git/session
// poll (its data reference churns each cycle), and without memo React re-applies
// `dangerouslySetInnerHTML` and rebuilds a byte-identical <svg> every time — a
// wasteful repaint that flickers the pointer over the row (visible on remote
// displays). memo skips the re-render entirely when `name`/`open` is unchanged.
export const FileTypeIcon = memo(function FileTypeIcon({ name }: { name: string }) {
  const [, setLoaded] = useState(false)
  const { html, complete } = iconHtml(name)
  useEffect(() => {
    if (complete) return
    let mounted = true
    void loadMoreIcons().then(() => { if (mounted) setLoaded(true) })
    return () => { mounted = false }
  }, [complete, name])
  return <span className="shrink-0 inline-flex" dangerouslySetInnerHTML={{ __html: html }} />
})

export const FolderIcon = memo(function FolderIcon({ open }: { open?: boolean }) {
  const Icon = open ? FolderOpen : Folder
  return <Icon size={14} className="shrink-0" color="#C09553" />
})
