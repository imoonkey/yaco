const folders = new Map<string, Set<string>>()

/** The open folders of the explorer in one checkout: it mounts again for each project and worktree. */
export function openFolders(projectName: string | null, worktree?: string | null): Set<string> {
  const key = `${projectName}:${worktree ?? ''}`
  const open = folders.get(key) ?? new Set()
  folders.set(key, open)
  return open
}

/** Each parent before its children, also a closed one: the rows of a child need its row. */
export function withParents(paths: Iterable<string>): Set<string> {
  const all = [...paths].flatMap(path => path.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/')))
  return new Set(all.sort())
}
