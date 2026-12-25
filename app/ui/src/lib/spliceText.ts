export interface TextSelection { start: number; end: number }

export function spliceText(
  text: string, selection: TextSelection | null, insert: string,
): { text: string; caret: number } {
  const before = text.slice(0, selection?.start)
  const after = selection ? text.slice(selection.end) : ''
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^\s/.test(after) ? ' ' : ''
  return { text: before + lead + insert + trail + after, caret: (before + lead + insert).length }
}
