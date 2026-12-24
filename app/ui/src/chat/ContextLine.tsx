// The row below the composer: which model works, and how much of its context is left.
import type { SessionContext } from './transcript'

/** Percent left from which the number is a warning. */
const LOW_PERCENT = 20

/** 420000 → "420k", 1000000 → "1M". */
function formatTokens(n: number): string {
  const k = Math.round(n / 1000)
  return k < 1000 ? `${k}k` : `${Math.round(k / 100) / 10}M`
}

export function ContextLine({ context }: { context: SessionContext | undefined }) {
  const { model, effort, tokens } = context ?? {}
  // Codex logs the model before its first answer: a session with no number yet says nothing.
  const name = tokens === undefined ? '' : [model, effort].filter(Boolean).join(' ')
  const usage = !tokens ? ''
    : tokens.left === null || tokens.window === null ? `${formatTokens(tokens.used)} used`
      : `${tokens.left}% left (${formatTokens(tokens.window)})`
  const low = tokens?.left != null && tokens.left <= LOW_PERCENT
  return (
    <div data-testid="chat-context" className="chat-context truncate" title={[name, usage].filter(Boolean).join(' · ') || undefined}>
      {name}{name && usage && ' · '}{usage && <span data-low={low || undefined}>{usage}</span>}
    </div>
  )
}
