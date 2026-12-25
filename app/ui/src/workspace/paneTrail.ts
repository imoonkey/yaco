import type { MobilePane } from '../hooks/workspaceTypes'

/** The panes that back goes through, the shown one last. Each is there once, except behind a link:
 * `openedFrom` is the pane of the link, and what the user opens after it stays behind that pane. */
export function nextTrail(trail: MobilePane[], pane: MobilePane, openedFrom: MobilePane | null): MobilePane[] {
  if (trail.at(-1) === pane) return trail
  if (trail.at(-1) === openedFrom) return [...trail, pane]
  const linked = trail.findIndex((other, i) => trail.indexOf(other) < i)
  if (linked > 0 && trail[linked - 1] === pane) return trail.slice(0, linked)
  const at = trail.indexOf(pane, Math.max(linked, 0))
  return at === -1 ? [...trail, pane] : trail.slice(0, at + 1)
}
