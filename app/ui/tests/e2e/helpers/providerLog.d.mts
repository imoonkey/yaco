export type Provider = 'claude' | 'codex'
type Records = object[]
export const RECORDS: Record<Provider, {
  user(n: number, text: string): Records
  assistant(n: number, text: string): Records
  run(n: number, command: string, output: string, failed?: boolean): Records
  running(n: number, command: string): Records
  look(n: number, path: string): Records
  edit(n: number, path: string, before: string, after: string): Records
  workIn(n: number, cwd: string, text: string): Records
  turnEnd(n: number, durationMs: number): Records
  interrupted(n: number): Records
  /** The agent starts a subagent, in the background. */
  subagentStart(n: number, agent: { id: string; name: string }): Records
  subagentEnd(n: number, agent: { id: string; name: string; start: number; failed?: boolean }): Records
}>
export function toLines(records: Records): string
