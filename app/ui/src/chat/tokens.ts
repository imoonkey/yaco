export function formatTokens(n: number): string {
  const k = Math.round(n / 1000)
  return k < 1000 ? `${k}k` : `${Math.round(k / 100) / 10}M`
}
