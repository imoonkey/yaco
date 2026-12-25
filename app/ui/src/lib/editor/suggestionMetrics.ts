// Free of content: only event names and counters, never text of a document or a path. The counters
// stay in the browser.

export const SUGGESTION_METRICS_PREFIX = 'yaco-inline-suggestions'

export type SuggestionEvent =
  | 'shown'
  | 'accepted_full'
  | 'accepted_word'
  | 'dismissed_escape'
  | 'dismissed_typing'
  | 'disabled_after_shown'
  | 'error'

export type SuggestionCounters = Record<SuggestionEvent, number>

export const SUGGESTION_EVENTS: readonly SuggestionEvent[] = [
  'shown',
  'accepted_full',
  'accepted_word',
  'dismissed_escape',
  'dismissed_typing',
  'disabled_after_shown',
  'error',
]

export function zeroCounters(): SuggestionCounters {
  return {
    shown: 0,
    accepted_full: 0,
    accepted_word: 0,
    dismissed_escape: 0,
    dismissed_typing: 0,
    disabled_after_shown: 0,
    error: 0,
  }
}

// At runtime too, because a caller with a wrong type could store text as a key.
const EVENT_SET: ReadonlySet<string> = new Set(SUGGESTION_EVENTS)

export function isSuggestionEvent(value: unknown): value is SuggestionEvent {
  return typeof value === 'string' && EVENT_SET.has(value)
}

// No path can get into the key.
function safeSlug(part: string): string {
  return part.replace(/[^A-Za-z0-9._-]/g, '_')
}

export function metricsKey(project: string, worktree?: string | null): string {
  return `${SUGGESTION_METRICS_PREFIX}:${safeSlug(project)}:${safeSlug(worktree ?? '')}`
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

// Only known keys with a number: text in a changed blob does not survive a write.
function sanitize(raw: unknown): SuggestionCounters {
  const counters = zeroCounters()
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    for (const event of SUGGESTION_EVENTS) {
      const value = record[event]
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        counters[event] = Math.floor(value)
      }
    }
  }
  return counters
}

export function readCounters(
  project: string,
  worktree?: string | null,
  storage: StorageLike | null = defaultStorage(),
): SuggestionCounters {
  if (!storage) return zeroCounters()
  try {
    const raw = storage.getItem(metricsKey(project, worktree))
    return raw ? sanitize(JSON.parse(raw)) : zeroCounters()
  } catch {
    return zeroCounters()
  }
}

export function recordSuggestionEvent(
  project: string,
  worktree: string | null | undefined,
  event: SuggestionEvent,
  storage: StorageLike | null = defaultStorage(),
): SuggestionCounters {
  const counters = readCounters(project, worktree, storage)
  if (!isSuggestionEvent(event)) return counters
  counters[event] += 1
  if (storage) {
    try {
      storage.setItem(metricsKey(project, worktree), JSON.stringify(counters))
    } catch {
      /* storage full / unavailable — metrics are best-effort */
    }
  }
  return counters
}
