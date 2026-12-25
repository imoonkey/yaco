import { readProjects, type Project } from 'yaco-cli/core/paths'

export type { Project }

export async function loadProjects(): Promise<Project[]> {
  return readProjects()
}
