import { useState, useRef, useEffect, useCallback } from 'react'
import { ChevronDown } from 'lucide-react'
import { isTaskScreenKey } from '../taskKeys'
import { useBackLayer } from '../../hooks/useBackLayer'
import { isImeKey } from '../../lib/typing'

type InlineEditProps = {
  value: string
  onSave: (value: string) => void
  type?: 'text' | 'textarea' | 'dropdown'
  options?: { value: string; label: string; color?: string }[]
  placeholder?: string
  className?: string
  displayClassName?: string
}

function DropdownPopover({ options, value, onSelect, onClose }: {
  options: { value: string; label: string; color?: string }[]
  value: string
  onSelect: (value: string) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useBackLayer(true, onClose)
  const [focusedIdx, setFocusedIdx] = useState(() => {
    const idx = options.findIndex(o => o.value === value)
    return idx >= 0 ? idx : 0
  })

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [onClose])

  // In the capture phase: the open menu takes the keys, and none goes to the graph below it.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!isTaskScreenKey(e)) return onClose()
      e.stopPropagation()
      if (e.key === 'Escape' || e.key === 'Tab') onClose()
      else if (e.key === 'ArrowDown') setFocusedIdx(i => Math.min(i + 1, options.length - 1))
      else if (e.key === 'ArrowUp') setFocusedIdx(i => Math.max(i - 1, 0))
      else if (e.key === 'Enter') onSelect(options[focusedIdx].value)
      else return
      e.preventDefault()
    }
    document.addEventListener('keydown', handler, true)
    return () => document.removeEventListener('keydown', handler, true)
  }, [onClose, onSelect, options, focusedIdx])

  return (
    <div
      ref={ref}
      className="absolute top-full left-0 mt-1 py-1 rounded-md z-30 min-w-[120px]"
      style={{
        backgroundColor: 'var(--sol-editor-bg)',
        border: '1px solid var(--sol-border)',
        boxShadow: 'var(--elevation-2)',
      }}
    >
      {options.map((opt, i) => {
        const isSelected = opt.value === value
        const isFocused = i === focusedIdx
        return (
          <button
            key={opt.value}
            onClick={() => onSelect(opt.value)}
            onMouseEnter={() => setFocusedIdx(i)}
            className={`flex items-center gap-2 w-full px-3 py-1.5 text-ui-sm text-left cursor-pointer transition-colors ${isSelected ? 'font-semibold' : 'font-normal'}`}
            style={{
              color: opt.color ?? 'var(--sol-text)',
              backgroundColor: isFocused
                ? 'var(--sol-hover-bg)'
                : isSelected
                  ? 'color-mix(in srgb, var(--sol-accent) 6%, transparent)'
                  : 'transparent',
            }}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

export function InlineEdit({
  value,
  onSave,
  type = 'text',
  options,
  placeholder,
  className = '',
  displayClassName = '',
}: InlineEditProps) {
  const [edit, setEdit] = useState<{ from: string; draft: string } | null>(null)
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  const editing = edit !== null
  const draft = edit?.draft ?? value
  const start = () => setEdit({ from: value, draft: value })
  const setDraft = (text: string) => setEdit(prev => (prev ? { ...prev, draft: text } : prev))

  useEffect(() => {
    if (editing && type !== 'dropdown') inputRef.current?.focus()
  }, [editing, type])

  /** Absent when the edit has ended. */
  const saveOpen = useRef<(() => void) | null>(null)
  useEffect(() => {
    saveOpen.current = edit && edit.draft !== edit.from && edit.draft !== value ? () => onSave(edit.draft) : null
  }, [edit, value, onSave])
  const cancel = useCallback(() => {
    saveOpen.current = null
    setEdit(null)
  }, [])
  const save = useCallback(() => {
    saveOpen.current?.()
    cancel()
  }, [cancel])
  // An input that goes away with its tab sends no `blur`.
  useEffect(() => () => saveOpen.current?.(), [])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (isImeKey(e.nativeEvent)) return
    if (e.key === 'Escape') { e.stopPropagation(); cancel() }
    if (e.key === 'Enter' && type !== 'textarea') { e.preventDefault(); save() }
    if (e.key === 'Enter' && e.metaKey && type === 'textarea') { e.preventDefault(); save() }
  }, [cancel, save, type])

  if (!edit) {
    if (type === 'dropdown') {
      const selected = options?.find(o => o.value === value)
      return (
        <span
          onClick={start}
          className={`inline-flex items-center gap-1 rounded px-1 py-0.5 cursor-pointer transition-colors hover:bg-sol-hover-bg ${displayClassName}`}
        >
          <span style={selected?.color ? { color: selected.color } : undefined}>
            {selected?.label ?? value}
          </span>
          <ChevronDown size={10} style={{ color: 'var(--sol-text)' }} />
        </span>
      )
    }

    return (
      <span
        onClick={start}
        className={`text-left rounded px-1 py-0.5 cursor-pointer transition-colors hover:bg-sol-hover-bg ${displayClassName}`}
        style={{ color: 'var(--sol-text-dark)' }}
      >
        {value || <span style={{ color: 'var(--sol-text-faint)', fontStyle: 'italic' }}>{placeholder ?? 'Click to edit'}</span>}
      </span>
    )
  }

  if (type === 'dropdown') {
    return (
      <div className="relative inline-block">
        <button
          className={`inline-flex items-center gap-1 rounded px-1 py-0.5 ${displayClassName}`}
          style={{
            border: '1.5px solid var(--sol-accent)',
            backgroundColor: 'var(--sol-editor-bg)',
          }}
        >
          <span style={{ color: options?.find(o => o.value === value)?.color ?? 'var(--sol-text)' }}>
            {options?.find(o => o.value === value)?.label ?? value}
          </span>
          <ChevronDown size={10} style={{ color: 'var(--sol-blue)' }} />
        </button>
        <DropdownPopover
          options={options ?? []}
          value={value}
          onSelect={(v) => { cancel(); if (v !== value) onSave(v) }}
          onClose={cancel}
        />
      </div>
    )
  }

  const changed = edit.from !== value && (
    <div role="status" className="text-ui-sm font-normal whitespace-pre-wrap" style={{ color: 'var(--sol-warning)' }}>
      The text changed while you edit. Your text replaces it, Esc keeps it: {value || '(empty)'}
    </div>
  )

  if (type === 'textarea') {
    return (
      <>
      <textarea
        ref={inputRef as React.RefObject<HTMLTextAreaElement>}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        rows={4}
        className={`w-full rounded px-2 py-1.5 outline-none resize-y text-ui-md ${className}`}
        style={{
          border: '1.5px solid var(--sol-accent)',
          backgroundColor: 'var(--sol-editor-bg)',
          color: 'var(--sol-text)',
          fontFamily: 'var(--font-ui)',
          lineHeight: 1.5,
        }}
      />
      {changed}
      </>
    )
  }

  return (
    <>
    <input
      ref={inputRef as React.RefObject<HTMLInputElement>}
      value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      className={`w-full rounded px-1.5 py-0.5 outline-none ${className}`}
      style={{
        border: '1.5px solid var(--sol-accent)',
        backgroundColor: 'var(--sol-editor-bg)',
        color: 'var(--sol-text-dark)',
        fontFamily: 'inherit',
        fontSize: 'inherit',
        fontWeight: 'inherit',
      }}
    />
    {changed}
    </>
  )
}
