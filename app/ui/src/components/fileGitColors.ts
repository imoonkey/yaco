export const GIT_COLORS: Record<string, string> = { M: 'var(--sol-warning)', U: 'var(--sol-diff-add)', A: 'var(--sol-diff-add)', D: 'var(--sol-diff-del)', C: 'var(--sol-status-error)' }

export const gitBackground = (status: string) => `color-mix(in srgb, ${GIT_COLORS[status]} 14%, transparent)`

export const GIT_STATUS_LABELS: Record<string, string> = { M: 'Modified', U: 'Untracked', A: 'Added', D: 'Deleted', C: 'Conflict: both sides changed it' }
