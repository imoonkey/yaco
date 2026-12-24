import { spawn } from 'node:child_process'
import { COMMAND_TIMEOUT_MS } from './constants'

export interface RunResult {
  /** Null when the command did not start or did not end in time. */
  status: number | null
  stdout: string
  stderr: string
  error?: Error
  timedOut?: true
}

interface RunOptions { env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number }

/** Run a short command off the event loop. It never rejects. A command that does not end
 *  in time is killed, and has the result `timedOut`. */
export function run(cmd: string, args: string[], { env = process.env, input = '', timeoutMs = COMMAND_TIMEOUT_MS }: RunOptions = {}): Promise<RunResult> {
  return new Promise((settle) => {
    const child = spawn(cmd, args, { env })
    if (!child.stdout) { // No file descriptor was free for the pipes.
      child.on('error', (error: Error) => settle({ status: null, stdout: '', stderr: '', error }))
      return
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      // A child of a wrapper script can hold the pipes open, and then there is no `close`.
      child.stdout.destroy()
      child.stderr.destroy()
      settle({ status: null, stdout, stderr, error: new Error(`no answer in ${timeoutMs} ms`), timedOut: true })
    }, timeoutMs)
    const resolve = (result: RunResult) => { clearTimeout(timer); settle(result) }
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf-8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf-8')
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.on('error', (error: Error) => resolve({ status: null, stdout, stderr, error }))
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.on('error', () => { /* closed before we could write */ })
    child.stdin.end(input)
  })
}

/** `lsof` of macOS is in `/usr/sbin`, which the PATH of a service does not always have.
 *  The options keep it from a wait for a dead network mount and for names of hosts and ports. */
export function lsof(args: string[], timeoutMs?: number): Promise<RunResult> {
  return run('lsof', ['-b', '-w', '-n', '-P', ...args], { env: { ...process.env, PATH: `${process.env.PATH ?? ''}:/usr/sbin` }, timeoutMs })
}
