import { execFile, type ExecFileException } from 'child_process'
import { plantedRepositoryError } from 'yaco-cli/core/worktree'
import { GIT_COMMAND_TIMEOUT_MS, GIT_MAX_BUFFER } from './constants'

/** Folder and environment of each git command that only reads. Throws when git would take
 *  a folder that only looks like a git directory for the repository.
 *
 *  Without `GIT_OPTIONAL_LOCKS` `git status` and `git diff` take `index.lock` to refresh
 *  the index, and a commit that runs at the same time in that checkout fails. `git diff`
 *  obeys only the config. `safe.bareRepository` is the check of git itself. */
function gitReadOptions(cwd: string): { cwd: string; env: NodeJS.ProcessEnv } {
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

/** The most git processes that the server runs at a time. */
const MAX_PROCESSES = 12
let running = 0
const waiting: Array<() => void> = []

export interface GitRead {
  /** What git wrote, also when it failed. */
  stdout: string
  error: ExecFileException | null
}

/** Run a git command that only reads. All git processes of the server start here. It rejects
 *  only for a folder that is no real repository. */
export async function readGit(
  cwd: string, args: string[], { timeout = GIT_COMMAND_TIMEOUT_MS, maxBuffer = GIT_MAX_BUFFER } = {},
): Promise<GitRead> {
  const options = gitReadOptions(cwd)
  if (running < MAX_PROCESSES) running++
  else await new Promise<void>(resolve => { waiting.push(resolve) }) // slot handed over by the finisher
  try {
    return await new Promise(resolve => {
      execFile('git', args, { ...options, encoding: 'utf-8', timeout, maxBuffer }, (error, stdout) => resolve({ stdout, error }))
    })
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}
