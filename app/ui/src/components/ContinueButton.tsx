import { useState } from 'react'

export function ContinueButton({ label = 'Continue', title, className = '', onContinue }: {
  label?: string
  title?: string
  className?: string
  /** Tells of its own failure. */
  onContinue: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation()
        setBusy(true)
        void onContinue().finally(() => setBusy(false))
      }}
      title={title}
      className={`${className} px-2 py-0.5 pointer-coarse:py-2 rounded text-ui-sm font-semibold cursor-pointer disabled:opacity-60 disabled:cursor-default`}
      style={{ color: 'var(--sol-text-dark)', border: '1px solid var(--sol-border)', backgroundColor: 'var(--sol-subtle-bg)' }}
    >
      {busy ? 'Continuing…' : label}
    </button>
  )
}
