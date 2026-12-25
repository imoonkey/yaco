export function clampLine(line: number): number {
  if (!Number.isFinite(line)) return 1
  return Math.max(1, Math.round(line))
}
