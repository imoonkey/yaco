export type DiffLineKind = 'added' | 'removed' | 'context' | 'hunk' | 'heading'

const KINDS: Record<string, DiffLineKind> = { '+': 'added', '-': 'removed', ' ': 'context', '@': 'hunk' }

export const diffLineKind = (line: string): DiffLineKind => KINDS[line.charAt(0)] ?? 'heading'
