export const PX_PER_UNIT = 48
export const LEFT_COL_PAD = 24
export const MIN_BAR = 8

export const STATE_COLORS: Record<string, string> = {
  ready: 'var(--sol-blue)',
  running: 'var(--sol-yellow)',
  done: 'var(--sol-green)',
  blocked: 'var(--sol-red)',
  cancelled: 'var(--sol-base1)',
}

export const BAR_INSET_Y = 6
export const BAR_RADIUS = 3
export const BAR_BASE_OPACITY = 0.9
export const CRITICAL_OUTLINE_COLOR = 'var(--sol-accent)'
export const CRITICAL_OUTLINE_WIDTH = 1.5
export const CYCLE_COLOR = 'var(--sol-red)'
export const HATCH_PATTERN_ID = 'gantt-assumed-hatch'
export const SUMMARY_BAR_HEIGHT = 6
export const SUMMARY_CAP_SIZE = 5
export const SUMMARY_BAR_OPACITY = 0.6

const WORKTREE_COLORS = [
  'var(--sol-cyan)',
  'var(--sol-violet)',
  'var(--sol-magenta)',
  'var(--sol-orange)',
  'var(--sol-blue)',
  'var(--sol-green)',
]

export function getWorktreeColor(slug: string): string {
  let hash = 0
  for (let i = 0; i < slug.length; i++) {
    hash = ((hash << 5) - hash + slug.charCodeAt(i)) | 0
  }
  return WORKTREE_COLORS[Math.abs(hash) % WORKTREE_COLORS.length]
}
