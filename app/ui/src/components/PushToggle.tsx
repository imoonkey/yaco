import { useEffect, useState } from 'react'
import { BellRing } from 'lucide-react'
import { toast } from 'sonner'
import { disablePush, enablePush, syncPush, type PushState } from '../lib/webPush'

const DETAIL: Record<PushState, string> = {
  on: 'This device gets a notification when YACO is closed.',
  off: 'Get a notification on this device when YACO is closed.',
  denied: 'Blocked. Allow notifications for YACO in the device or browser settings.',
  'needs-install': 'Add YACO to the Home Screen first, and open it from there.',
  unknown: 'The server did not answer. Close this panel and open it again.',
  unsupported: 'Not supported. Push needs HTTPS and a browser with Web Push.',
}

/** Push notifications for this device: the state, and the switch when there is one. */
export function PushToggle() {
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void syncPush().then((next) => { if (active) setState(next) })
    return () => { active = false }
  }, [])

  if (!state) return null
  const switchable = state === 'on' || state === 'off'

  const toggle = async () => {
    setBusy(true)
    try {
      setState(await (state === 'on' ? disablePush() : enablePush()))
    } catch (err) {
      toast.error(`Push notifications: ${err instanceof Error ? err.message : err}`)
      setState(await syncPush()) // the browser part can have succeeded
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-center gap-2 px-3 py-2 shrink-0" style={{ borderTop: '1px solid var(--sol-border)' }}>
      <BellRing size={13} className="shrink-0" style={{ color: 'var(--sol-text-faint)' }} />
      <div className="flex-1 min-w-0" style={{ lineHeight: 'var(--lh-tight)' }}>
        <div className="text-ui-sm font-semibold" style={{ color: 'var(--sol-text-dark)' }}>Push notifications</div>
        <div className="text-ui-xs" style={{ color: 'var(--sol-text)' }}>{DETAIL[state]}</div>
      </div>
      {switchable && (
        <button
          type="button"
          role="switch"
          aria-checked={state === 'on'}
          aria-label="Push notifications on this device"
          disabled={busy}
          onClick={toggle}
          className="shrink-0 rounded-md border px-2.5 py-1 text-ui-sm font-semibold cursor-pointer disabled:opacity-50"
          style={{
            borderColor: 'var(--sol-border)',
            color: state === 'on' ? 'var(--sol-blue)' : 'var(--sol-text)',
          }}
        >
          {busy ? '…' : state === 'on' ? 'On' : 'Off'}
        </button>
      )}
    </div>
  )
}
