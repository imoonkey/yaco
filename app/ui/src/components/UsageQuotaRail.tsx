import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, RefreshCw } from 'lucide-react'
import { ProviderIcon } from './SessionIcons'
import { UsageCards } from './UsageCards'
import { AccountList } from './AccountList'
import {
  compactGroups, highestPercent, staleNote, summaryLabel, tone, type UsageState,
} from './usageModel'

interface UsageQuotaRailProps {
  state: UsageState
}

export function UsageQuotaRail({ state }: UsageQuotaRailProps) {
  const { data, error, loading, refresh, refreshing } = state
  const [open, setOpen] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const rootRef = useRef<HTMLDivElement>(null)
  const groups = useMemo(() => compactGroups(data), [data])

  useEffect(() => {
    const id = setInterval(() => { setNowMs(Date.now()) }, 60_000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    if (!open) return
    const closeOnPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', closeOnPointerDown, true)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const unavailable = error && !data
  const label = summaryLabel(groups)

  return (
    <div ref={rootRef} className="relative min-w-0">
      <div className="usage-quota-shell flex h-8 max-w-full overflow-hidden rounded-lg border">
        <div
          className="usage-quota-summary flex min-w-0 flex-1 items-stretch overflow-hidden"
          style={{ color: 'var(--sol-text-dark)' }}
        >
        {loading && !data && (
          <span className="flex items-center px-3 text-ui-xs">Loading usage…</span>
        )}
        {unavailable && (
          <span className="flex items-center gap-1.5 px-3 text-ui-xs" style={{ color: 'var(--sol-red)' }}>
            Usage unavailable
            <ChevronDown size={11} />
          </span>
        )}
        {!loading && !unavailable && groups.length === 0 && (
          <span className="flex items-center px-3 text-ui-xs">No quota reported</span>
        )}

        {groups.length > 0 && (
          <span className="flex items-center gap-2.5 px-2.5">
            {groups.map((group) => (
              <span
                key={group.key}
                className={`flex items-center gap-1 text-ui-md whitespace-nowrap ${staleNote(group.usage) ? 'opacity-60' : ''}`}
                title={staleNote(group.usage)}
              >
                <ProviderIcon provider={group.key} className="h-4 w-4 shrink-0" />
                {highestPercent(group.metrics) === null ? (
                  <span style={{ color: 'var(--sol-text-faint)' }}>—</span>
                ) : (
                  <span
                    className="text-ui-md tabular-nums font-semibold"
                    style={{ color: tone(highestPercent(group.metrics) ?? 0) }}
                  >
                    {Math.round(highestPercent(group.metrics) ?? 0)}%
                  </span>
                )}
              </span>
            ))}
          </span>
        )}
        </div>
        <button
          type="button"
          onClick={() => { void refresh() }}
          disabled={refreshing}
          aria-label="Refresh usage"
          title={refreshing ? 'Refreshing usage…' : 'Refresh usage'}
          className="usage-quota-refresh flex w-7 shrink-0 items-center justify-center border-l cursor-pointer disabled:cursor-default"
          style={{ color: 'var(--sol-text)', borderColor: 'var(--sol-border)', opacity: refreshing ? 0.55 : 1 }}
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
        </button>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls="usage-quota-details"
          aria-label={`${open ? 'Hide' : 'Show'} usage details${label ? `. ${label}` : ''}`}
          title={open ? 'Hide usage details' : 'Show usage details'}
          className="usage-quota-toggle flex w-7 shrink-0 items-center justify-center cursor-pointer"
          style={{ color: 'var(--sol-text-dark)' }}
        >
          {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>

      {open && (
        <div
          id="usage-quota-details"
          role="region"
          aria-label="Usage details"
          className="usage-quota-popover absolute right-0 top-full z-30 mt-1.5 w-[560px] max-w-[calc(100vw-24px)] rounded-xl border p-3.5"
        >
          <div>
            <span>
              <span className="text-ui-xl font-semibold" style={{ color: 'var(--sol-text-dark)' }}>Usage</span>
              <span className="ml-2 text-ui-md" style={{ color: 'var(--sol-text)' }}>Quota consumed</span>
            </span>
          </div>

          {error && (
            <div role="status" className="mt-2 text-ui-xs" style={{ color: 'var(--sol-red)' }}>
              {error.message}
            </div>
          )}
          {loading && !data && (
            <div className="mt-2 text-ui-xs" style={{ color: 'var(--sol-text-faint)' }}>Loading usage…</div>
          )}

          <UsageCards groups={groups} className="mt-3 grid-cols-1 sm:grid-cols-2" />
          <AccountList nowMs={nowMs} onSwitched={() => { void refresh() }} />
        </div>
      )}
    </div>
  )
}
