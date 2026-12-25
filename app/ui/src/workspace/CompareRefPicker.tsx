import { useState, useRef, useCallback } from 'react'
import { ChevronDown, ArrowUpDown } from 'lucide-react'
import { RefSearchDropdown } from './RefSearchDropdown'

interface CompareRefPickerProps {
  base: string
  compare: string
  onChange: (base: string, compare: string) => void
  projectName: string
  worktree: string | null | undefined
}

export function CompareRefPicker({ base, compare, onChange, projectName, worktree }: CompareRefPickerProps) {
  const [openRow, setOpenRow] = useState<'base' | 'compare' | null>(null)
  const [swapKey, setSwapKey] = useState(0)
  const row = (id: 'base' | 'compare') => ({
    open: openRow === id,
    onToggle: () => setOpenRow(openRow === id ? null : id),
    onClose: () => setOpenRow(null),
    projectName, worktree,
  })

  const handleSwap = useCallback(() => {
    setSwapKey(k => k + 1)
    onChange(compare, base)
  }, [base, compare, onChange])

  return (
    <div
      data-compare
      className="mx-1 mb-1 rounded-md"
      style={{
        borderTop: '2px solid var(--sol-accent)',
        backgroundColor: 'color-mix(in srgb, var(--sol-accent) 3%, var(--sol-bg))',
      }}
    >
      <RefRow label="base" value={base} className="mt-1" {...row('base')} onSelect={ref => onChange(ref, compare)} />

      <div className="flex justify-center h-[14px] items-center">
        <button
          key={swapKey}
          className="flex items-center justify-center cursor-pointer rounded-sm w-[18px] h-[14px]"
          style={{
            color: 'var(--sol-text)',
            transition: 'color 120ms, background-color 120ms',
            animation: swapKey > 0 ? 'swap-rotate 300ms cubic-bezier(0.2, 0, 0, 1)' : undefined,
          }}
          onMouseEnter={e => { e.currentTarget.style.color = 'var(--sol-blue)'; e.currentTarget.style.backgroundColor = 'var(--sol-hover-bg)' }}
          onMouseLeave={e => { e.currentTarget.style.color = 'var(--sol-text)'; e.currentTarget.style.backgroundColor = '' }}
          onClick={handleSwap}
          title="Swap base and compare"
        >
          <ArrowUpDown size={10} />
        </button>
      </div>

      <RefRow label="head" value={compare} className="mb-1" {...row('compare')} onSelect={ref => onChange(base, ref)} />
    </div>
  )
}

function RefRow({ label, value, className, open, onToggle, onSelect, onClose, projectName, worktree }: {
  label: string
  value: string
  className: string
  open: boolean
  onToggle: () => void
  onSelect: (ref: string) => void
  onClose: () => void
  projectName: string
  worktree: string | null | undefined
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  return (
    <>
      <div
        ref={rowRef}
        className={`flex items-center h-[22px] cursor-pointer rounded-sm mx-1 ${className}`}
        style={{ transition: 'background-color 120ms' }}
        onClick={onToggle}
        onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--sol-hover-bg)')}
        onMouseLeave={e => (e.currentTarget.style.backgroundColor = '')}
      >
        <span
          className="w-[50px] shrink-0 text-ui-2xs uppercase tracking-wider font-semibold px-1.5"
          style={{ color: 'var(--sol-text)' }}
        >{label}</span>
        <span
          className="flex-1 text-ui-md truncate font-medium"
          style={{ color: 'var(--sol-text-dark)', fontFamily: 'var(--font-mono)', letterSpacing: '-0.01em' }}
        >{value}</span>
        <ChevronDown
          size={10}
          className="shrink-0 mr-1"
          style={{
            color: open ? 'var(--sol-blue)' : 'var(--sol-text)',
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 200ms cubic-bezier(0.2, 0, 0, 1), color 120ms',
          }}
        />
      </div>
      {/* Beside the row and not in it, or a click in the list toggles the row. */}
      <RefSearchDropdown open={open} anchorRef={rowRef} projectName={projectName} worktree={worktree} onSelect={onSelect} onClose={onClose} />
    </>
  )
}
