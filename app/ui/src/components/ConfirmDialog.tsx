import { useRef } from 'react'
import { DialogHeader, DialogShell } from './DialogShell'

export function ConfirmDialog({ title, description, confirmLabel, danger, onConfirm, onClose }: {
  title: string
  description?: string
  confirmLabel?: string
  danger?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  const confirmRef = useRef<HTMLButtonElement>(null)

  return (
    <DialogShell onClose={onClose} autoFocusRef={confirmRef} className="rounded-xl w-full mx-4" style={{ maxWidth: 360 }}>
      <DialogHeader title={title} onClose={onClose} />

      {description && (
        <div className="px-4 py-3 text-ui-md" style={{ color: 'var(--sol-text)' }}>
          {description}
        </div>
      )}

      <div
        className="flex items-center justify-end gap-2 px-4 py-3"
        style={{ borderTop: '1px solid var(--sol-tab-bg)' }}
      >
        <button
          onClick={onClose}
          className="px-3.5 py-1.5 rounded-md text-ui-md cursor-pointer hover:opacity-85"
          style={{ color: 'var(--sol-text-dim)', backgroundColor: 'var(--sol-input-bg)', transition: 'all 120ms cubic-bezier(0.2, 0, 0, 1)' }}
        >
          Cancel
        </button>
        <button
          ref={confirmRef}
          onClick={() => { onConfirm(); onClose() }}
          className="px-3.5 py-1.5 rounded-md text-ui-md font-medium cursor-pointer hover:opacity-85"
          style={{
            backgroundColor: danger ? 'var(--sol-red)' : 'var(--sol-accent)',
            color: danger ? 'var(--sol-on-fill)' : 'var(--sol-base3)',
            transition: 'all 120ms cubic-bezier(0.2, 0, 0, 1)',
          }}
        >
          {confirmLabel ?? 'Confirm'}
        </button>
      </div>
    </DialogShell>
  )
}
