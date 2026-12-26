const folders = new Map<string, Set<string>>()

/** The open folders of the explorer in one checkout: it mounts again for each project and worktree. */
export function openFolders(projectName: string | null, worktree?: string | null): Set<string> {
  const key = `${projectName}:${worktree ?? ''}`
  const open = folders.get(key) ?? new Set()
  folders.set(key, open)
  return open
}
