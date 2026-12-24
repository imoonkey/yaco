// The bar below the composer, as the terminal of the agent has it: where it works, which
// model, how much context is left, what it may do, and what runs in the background.
import type { SessionContext } from './transcript'

/** Percent left from which the number is a warning, and from which it is urgent. */
const LOW_PERCENT = 20
const URGENT_PERCENT = 10

/** A branch that is cut to less than this says nothing. */
const MIN_BRANCH_CHARS = 9

/** 420000 → "420k", 1000000 → "1M". */
function formatTokens(n: number): string {
  const k = Math.round(n / 1000)
  return k < 1000 ? `${k}k` : `${Math.round(k / 100) / 10}M`
}

function usageText(tokens: SessionContext['tokens']): string {
  if (!tokens) return ''
  const { used, window, left } = tokens
  return left === null || window === null ? `${formatTokens(used)} used` : `${left}% left (${formatTokens(window)})`
}

function levelOf(left: number | null | undefined): 'low' | 'urgent' | undefined {
  if (left == null || left > LOW_PERCENT) return undefined
  return left > URGENT_PERCENT ? 'low' : 'urgent'
}

/** "1 shell, 2 agents" */
function backgroundText(background: SessionContext['background']): string {
  const kinds = ['shell', 'monitor', 'agent'] as const
  return kinds.flatMap(kind => {
    const n = background?.[kind] ?? 0
    return n > 0 ? [`${n} ${kind}${n > 1 ? 's' : ''}`] : []
  }).join(', ')
}

export function StatusBar({ context = {} }: { context: SessionContext | undefined }) {
  const { model, effort, tokens, mode, place, background } = context
  // Codex logs the model before its first answer: a session with no number yet does not say it.
  const name = tokens === undefined ? '' : [model, effort].filter(Boolean).join(' ')
  const usage = usageText(tokens)
  const running = backgroundText(background)
  return (
    <div data-testid="chat-status-bar" className="chat-status-bar">
      <div className="chat-status-group">
        {place && (
          <span className="chat-status-place" title={[place.path, place.branch].filter(Boolean).join('\n')}>
            <span data-part="folder">{place.path.split('/').at(-1) || place.path}</span>
            {/* Cut at its start: the end of a branch names the task. */}
            {place.branch && <span data-part="branch" style={{ flexBasis: `${Math.min(place.branch.length + 2, MIN_BRANCH_CHARS)}ch` }}>(<span><bdi>{place.branch}</bdi></span>)</span>}
          </span>
        )}
        {name && <span data-part="model">{name}</span>}
        {usage && <span data-part="context" data-level={levelOf(tokens?.left)}>{usage}</span>}
      </div>
      <div className="chat-status-group">
        {mode && <span data-part="mode" data-tone={mode.tone}>{mode.text}</span>}
        {running && <span data-part="background" title={running}>{running}</span>}
      </div>
    </div>
  )
}
