import { readProjects, type Project } from 'yaco-cli/core/paths'

export type { Project }

/** Only `yaco project` changes it, under a lock. */

export async function loadProjects(): Promise<Project[]> {
  return readProjects()
}
