// The Accounts section of the usage popover: saved logins per provider, the
// quota windows of each, and a Use button that switches the machine-wide login.
import { useState } from 'react'
import { ProviderIcon } from './SessionIcons'
import { compactGroups, remainingTime, staleNote, tone } from './usageModel'
import { useAccounts } from '../hooks/useApi'
import type { ProviderAccounts, ProviderUsage, SavedAccount } from '../types'
import { errorText } from '../lib/apiError'

/** The same windows, labels and order as the quota rail; one reset time (the earliest). */
function QuotaCell({ usage, nowMs }: { usage: ProviderUsage | null | undefined, nowMs: number }) {
  if (usage === undefined) return <span style={{ color: 'var(--sol-text-faint)' }}>…</span>
  const metrics = usage ? compactGroups([usage])[0]?.metrics ?? [] : []
  if (metrics.length === 0) {
    return <span title={usage?.error?.message ?? 'Quota unavailable'} style={{ color: 'var(--sol-text-faint)' }}>—</span>
  }
  const resetsAt = metrics.map((item) => item.resetsAt).filter((value): value is string => value !== undefined).sort()[0]
  const stale = usage ? staleNote(usage) : undefined
  return (
    <span
      className={`flex items-center gap-2 whitespace-nowrap tabular-nums ${stale ? 'opacity-60' : ''}`}
      title={stale}
      style={{ fontFamily: 'var(--font-mono)' }}
    >
      {metrics.map((item) => (
        <span key={item.key} data-window={item.key}>
          <span style={{ color: 'var(--sol-text)' }}>{item.label} </span>
          <span className="font-semibold" style={{ color: tone(item.percent) }}>{Math.round(item.percent)}%</span>
        </span>
      ))}
      <span style={{ color: 'var(--sol-text)' }}>· {remainingTime(resetsAt, nowMs)}</span>
    </span>
  )
}

interface SaveLiveProps {
  entry: ProviderAccounts
  disabled: boolean
  onSave: () => void
}

function SaveLive({ entry, disabled, onSave }: SaveLiveProps) {
  return (
    <div className="mt-1.5 flex items-center gap-1.5 text-ui-sm">
      <span className="min-w-0 truncate" style={{ color: 'var(--sol-text)' }}>
        Current login{entry.live?.email ? ` ${entry.live.email}` : ''} is not saved
      </span>
      <button
        type="button"
        onClick={onSave}
        disabled={disabled}
        aria-label={`Save the current ${entry.provider} login`}
        className="rounded border px-2 py-0.5 cursor-pointer disabled:cursor-default disabled:opacity-50"
        style={{ borderColor: 'var(--sol-border)', color: 'var(--sol-text-dark)' }}
      >
        Save
      </button>
    </div>
  )
}

interface AccountListProps {
  nowMs: number
  /** Called after a switch so the live usage is fetched again. */
  onSwitched: () => void
}

export function AccountList({ nowMs, onSwitched }: AccountListProps) {
  const { accounts, error, quotas, use, save } = useAccounts()
  const [message, setMessage] = useState<{ text: string, failed: boolean } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  /** One mutation at a time; resolves true on success. */
  const run = async (key: string, action: () => Promise<string | undefined>): Promise<boolean> => {
    if (busy !== null) return false
    setBusy(key)
    try {
      const text = await action()
      setMessage(text ? { text, failed: false } : null)
      return true
    } catch (e) {
      setMessage({ text: errorText(e), failed: true })
      return false
    } finally {
      setBusy(null)
    }
  }

  const switchTo = (provider: string, account: SavedAccount) => run(`${provider}/${account.name}`, async () => {
    const result = await use(provider, account.name)
    onSwitched()
    return result.notice
  })

  if (error && !accounts) {
    return <div className="mt-3 text-ui-xs" style={{ color: 'var(--sol-red)' }}>Accounts: {error.message}</div>
  }
  if (!accounts) return null

  return (
    <section aria-label="Accounts" className="mt-3 border-t pt-2.5" style={{ borderColor: 'var(--sol-border)' }}>
      <h3 className="text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>Accounts</h3>
      {message && (
        <div role="status" className="mt-1 text-ui-sm" style={{ color: message.failed ? 'var(--sol-red)' : 'var(--sol-text)' }}>
          {message.text}
        </div>
      )}
      {accounts.map((entry) => (
        <div key={entry.provider} data-provider={entry.provider} className="mt-2">
          <div className="flex items-center gap-1.5 text-ui-md font-medium" style={{ color: 'var(--sol-text-dark)' }}>
            <ProviderIcon provider={entry.provider} className="h-4 w-4 shrink-0" />
            {entry.provider}
          </div>
          {entry.error && (
            <div className="mt-1 text-ui-xs" style={{ color: 'var(--sol-red)' }}>{entry.error.message}</div>
          )}
          {entry.accounts.length === 0 && !entry.error && (
            <div className="mt-1 text-ui-sm" style={{ color: 'var(--sol-text-faint)' }}>No saved accounts</div>
          )}
          {entry.accounts.map((account) => {
            const key = `${entry.provider}/${account.name}`
            const quota = quotas[key]
            return (
              <div key={key} data-account={account.name} className="mt-1 flex items-center gap-2 text-ui-md">
                <span className="min-w-0 flex-1 truncate font-medium" style={{ color: 'var(--sol-text-dark)' }}>{account.name}</span>
                <QuotaCell usage={quota} nowMs={nowMs} />
                {account.active ? (
                  <span
                    className="rounded px-1.5 py-0.5 text-ui-sm font-medium"
                    style={{ color: 'var(--sol-green)', backgroundColor: 'var(--sol-subtle-bg)' }}
                  >
                    Active
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => { void switchTo(entry.provider, account) }}
                    disabled={busy !== null}
                    aria-label={`Use ${entry.provider} account ${account.name}`}
                    className="rounded border px-2 py-0.5 text-ui-sm cursor-pointer disabled:cursor-default disabled:opacity-50"
                    style={{ borderColor: 'var(--sol-border)', color: 'var(--sol-text-dark)' }}
                  >
                    {busy === key ? 'Switching…' : 'Use'}
                  </button>
                )}
              </div>
            )
          })}
          {entry.live && !entry.live.profile && (
            <SaveLive
              entry={entry}
              disabled={busy !== null}
              onSave={() => {
                void run(`${entry.provider}/save`, async () => {
                  await save(entry.provider)
                  return undefined
                })
              }}
            />
          )}
        </div>
      ))}
    </section>
  )
}
