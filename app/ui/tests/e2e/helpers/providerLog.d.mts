export type Provider = 'claude' | 'codex'
type Records = object[]
export const RECORDS: Record<Provider, {
  user(n: number, text: string): Records
  assistant(n: number, text: string): Records
  run(n: number, command: string, output: string, failed?: boolean): Records
  running(n: number, command: string): Records
  edit(n: number, path: string, before: string, after: string): Records
  workIn(n: number, cwd: string, text: string): Records
  turnEnd(n: number, durationMs: number): Records
  interrupted(n: number): Records
}>
export function toLines(records: Records): string
