import { isDiffTab, parseDiffTab } from '../hooks/workspaceTypes'
import { parentOf } from './compareState'

function truncateRef(ref: string): string {
  return ref.length > 12 ? ref.slice(0, 11) + '…' : ref
}

export function tabName(tab: string): string {
  if (isDiffTab(tab)) {
    const parsed = parseDiffTab(tab)
    if (!parsed) return tab
    const filename = parsed.path.split('/').pop() || parsed.path
    if (parsed.base && parsed.compare) {
      if (parsed.base === parentOf(parsed.compare)) return `${filename} (${truncateRef(parsed.compare)})`
      return `${filename} (${truncateRef(parsed.base)}..${truncateRef(parsed.compare)})`
    }
    return filename
  }
  return tab.split('/').pop() || tab
}

function labelPath(tab: string): string {
  return parseDiffTab(tab)?.path ?? tab
}

/** A plain diff looks like the tab of its file, with only an aria-hidden icon as the difference. */
export function tabCloseLabel(tab: string): string {
  const parsed = parseDiffTab(tab)
  const isPlainDiff = parsed !== null && !(parsed.base && parsed.compare)
  return `Close ${tabName(tab)}${isPlainDiff ? ' (diff)' : ''}`
}

export function computeDisambigSuffixes(tabs: string[]): Map<string, string> {
  const suffixes = new Map<string, string>()

  // A file and its diff look different already, so they need no suffix.
  const byLabel = new Map<string, string[]>()
  for (const tab of tabs) {
    const key = `${isDiffTab(tab) ? 'diff' : 'file'}:${tabName(tab)}`
    const group = byLabel.get(key)
    if (group) group.push(tab)
    else byLabel.set(key, [tab])
  }

  for (const [, group] of byLabel) {
    if (group.length < 2) continue
    const parentSegments = group.map(tab => {
      const parts = labelPath(tab).split('/')
      return parts.slice(0, -1)
    })
    for (let gi = 0; gi < group.length; gi++) {
      const myParts = parentSegments[gi]
      for (let depth = 1; depth <= myParts.length; depth++) {
        const suffix = myParts.slice(-depth).join('/')
        const unique = parentSegments.every((other, oi) =>
          oi === gi || other.slice(-depth).join('/') !== suffix
        )
        if (unique) { suffixes.set(group[gi], suffix); break }
      }
      if (!suffixes.has(group[gi]) && myParts.length > 0) {
        suffixes.set(group[gi], myParts.join('/'))
      }
    }
  }
  return suffixes
}
