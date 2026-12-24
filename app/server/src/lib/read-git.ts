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

/** The most git processes that the server runs at a time, and of them in one folder: a slow
 *  repo must not hold the others. */
const MAX_PROCESSES = 12
const MAX_PER_FOLDER = 4
let running = 0
const runningIn = new Map<string, number>()
const waiting: Array<{ cwd: string; start: () => void }> = []

const canStart = (cwd: string): boolean => running < MAX_PROCESSES && (runningIn.get(cwd) ?? 0) < MAX_PER_FOLDER

function takeSlot(cwd: string): void {
  running++
  runningIn.set(cwd, (runningIn.get(cwd) ?? 0) + 1)
}

function freeSlot(cwd: string): void {
  running--
  const left = runningIn.get(cwd)! - 1
  if (left > 0) runningIn.set(cwd, left)
  else runningIn.delete(cwd)
  const next = waiting.findIndex(w => canStart(w.cwd))
  if (next === -1) return
  const [{ cwd: nextCwd, start }] = waiting.splice(next, 1)
  takeSlot(nextCwd)
  start()
}

export interface GitRead {
  /** What git wrote, also when it failed. */
  stdout: string
  error: ExecFileException | null
  /** The run time of git, without the wait for a slot. */
  ms: number
}

/** Run a git command that only reads. All git processes of the server start here. It rejects
 *  only for a folder that is no real repository. */
export async function readGit(
  cwd: string, args: string[], { timeout = GIT_COMMAND_TIMEOUT_MS, maxBuffer = GIT_MAX_BUFFER } = {},
): Promise<GitRead> {
  const options = gitReadOptions(cwd)
  if (canStart(cwd)) takeSlot(cwd)
  else await new Promise<void>(start => { waiting.push({ cwd, start }) }) // `freeSlot` takes the slot
  const start = Date.now()
  try {
    return await new Promise(resolve => {
      execFile('git', args, { ...options, encoding: 'utf-8', timeout, maxBuffer }, (error, stdout) => resolve({ stdout, error, ms: Date.now() - start }))
    })
  } catch (e) { // `execFile` throws when it cannot start a process.
    return { stdout: '', error: e as ExecFileException, ms: Date.now() - start }
  } finally {
    freeSlot(cwd)
  }
}
