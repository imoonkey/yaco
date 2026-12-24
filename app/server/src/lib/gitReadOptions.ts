import { plantedRepositoryError } from 'yaco-cli/core/worktree'

/** Folder and environment of each git command that only reads. Throws when git would take
 *  a folder that only looks like a git directory for the repository.
 *
 *  Without `GIT_OPTIONAL_LOCKS` `git status` and `git diff` take `index.lock` to refresh
 *  the index, and a commit that runs at the same time in that checkout fails. `git diff`
 *  obeys only the config. `safe.bareRepository` is the check of git itself. */
export function gitReadOptions(cwd: string): { cwd: string; env: NodeJS.ProcessEnv } {
  const error = plantedRepositoryError(cwd)
  if (error) throw new Error(error)
  const n = Number(process.env.GIT_CONFIG_COUNT ?? 0)
  return {
    cwd,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_CONFIG_COUNT: String(n + 2),
      [`GIT_CONFIG_KEY_${n}`]: 'diff.autoRefreshIndex',
      [`GIT_CONFIG_VALUE_${n}`]: 'false',
      [`GIT_CONFIG_KEY_${n + 1}`]: 'safe.bareRepository',
      [`GIT_CONFIG_VALUE_${n + 1}`]: 'explicit',
    },
  }
}
