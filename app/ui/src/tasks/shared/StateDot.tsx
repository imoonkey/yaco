import { STATE_COLORS } from '../taskGraphConstants'
import type { TaskState } from '../model/taskModel'

const DONE_RADIUS = 3.5

/** `slash` is half the length of the line in it. */
export function StateShape({ state, cx, cy, r, slash }: { state: TaskState; cx: number; cy: number; r: number; slash: number }) {
  const color = STATE_COLORS[state] ?? 'var(--sol-base1)'
  if (state === 'done') return <circle cx={cx} cy={cy} r={DONE_RADIUS} fill={color} />
  const dy = state === 'blocked' ? slash : 0
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth={1.5} />
      {state === 'running' && <path d={`M ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${cx} ${cy + r} Z`} fill={color} />}
      {(state === 'blocked' || state === 'cancelled') && (
        <line x1={cx - slash} y1={cy - dy} x2={cx + slash} y2={cy + dy} stroke={color} strokeWidth={1.5} strokeLinecap="round" />
      )}
    </>
  )
}

export function StateDot({ state }: { state: TaskState }) {
  return <svg width={8} height={8} viewBox="0 0 8 8" className="shrink-0">{state in STATE_COLORS && <StateShape state={state} cx={4} cy={4} r={3} slash={2} />}</svg>
}
