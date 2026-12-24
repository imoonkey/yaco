import {
  readProjects,
  ensureYacoHome as coreEnsureYacoHome,
  type Project,
} from 'yaco-cli/core/paths'

export type { Project }

/** The read side of the project registry. `yaco project` changes it, under a lock. */

export async function ensureYacoHome(): Promise<void> {
  coreEnsureYacoHome()
}

export async function loadProjects(): Promise<Project[]> {
  return readProjects()
}
