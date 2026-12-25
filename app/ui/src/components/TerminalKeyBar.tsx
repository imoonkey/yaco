import { useState, useRef, useEffect } from 'react'
import { Copy, Ellipsis, SquarePen } from 'lucide-react'
import type { ComponentProps, MouseEvent, SyntheticEvent, TouchEvent } from 'react'
import { nativeContextMenuDisabledProps } from './nativeContextMenu'

type KeyDef = {
  id: TerminalKeyBarKey
  label: string
  ariaLabel: string
  seq: string
  repeatable?: true
}

export type TerminalKeyBarKey =
  | 'escape'
  | 'tab'
  | 'enter'
  | 'page-up'
  | 'page-down'
  | 'arrow-left'
  | 'arrow-down'
  | 'arrow-up'
  | 'arrow-right'
  | 'ctrl-c'
  | 'ctrl-d'
  | 'ctrl-k'
  | 'ctrl-o'
  | 'ctrl-b'
  | 'ctrl-a'
  | 'ctrl-e'
  | 'ctrl-w'
  | 'ctrl-u'

export type Modifiers = { ctrl: boolean; shift: boolean; meta: boolean }

const PRIMARY_KEYS: KeyDef[] = [
  { id: 'escape', label: 'Esc', ariaLabel: 'Escape', seq: '\x1b' },
  { id: 'tab', label: 'Tab', ariaLabel: 'Tab', seq: '\t' },
  { id: 'page-up', label: 'PgU', ariaLabel: 'Page Up', seq: '\x1b[5~', repeatable: true },
  { id: 'page-down', label: 'PgD', ariaLabel: 'Page Down', seq: '\x1b[6~', repeatable: true },
  { id: 'enter', label: '↵', ariaLabel: 'Enter', seq: '\r' },
  { id: 'arrow-left', label: '←', ariaLabel: 'Left arrow', seq: '\x1b[D', repeatable: true },
  { id: 'arrow-down', label: '↓', ariaLabel: 'Down arrow', seq: '\x1b[B', repeatable: true },
  { id: 'arrow-up', label: '↑', ariaLabel: 'Up arrow', seq: '\x1b[A', repeatable: true },
  { id: 'arrow-right', label: '→', ariaLabel: 'Right arrow', seq: '\x1b[C', repeatable: true },
]

const SECONDARY_KEYS: KeyDef[] = [
  { id: 'ctrl-c', label: 'C', ariaLabel: 'Control C', seq: '\x03' },
  { id: 'ctrl-d', label: 'D', ariaLabel: 'Control D', seq: '\x04' },
  { id: 'ctrl-b', label: 'B', ariaLabel: 'Control B', seq: '\x02' },
  { id: 'ctrl-o', label: 'O', ariaLabel: 'Control O', seq: '\x0f' },
  { id: 'ctrl-a', label: 'A', ariaLabel: 'Control A', seq: '\x01' },
  { id: 'ctrl-e', label: 'E', ariaLabel: 'Control E', seq: '\x05' },
  { id: 'ctrl-u', label: 'U', ariaLabel: 'Control U', seq: '\x15' },
  { id: 'ctrl-k', label: 'K', ariaLabel: 'Control K', seq: '\x0b' },
  { id: 'ctrl-w', label: 'W', ariaLabel: 'Control W', seq: '\x17' },
]

const ALL_KEYS = [...PRIMARY_KEYS, ...SECONDARY_KEYS]

const MODIFIERS = [
  { id: 'ctrl', label: 'Ctrl', ariaLabel: 'Control modifier' },
  { id: 'shift', label: '⇧', ariaLabel: 'Shift modifier' },
  { id: 'meta', label: '⌘', ariaLabel: 'Meta modifier' },
] as const

const BTN =
  'touch-reach flex-1 h-7 px-1.5 max-[380px]:px-1 rounded bg-(--sol-subtle-bg) active:bg-(--sol-subtle-bg-active) text-(--sol-base01) font-mono text-ui-md select-none touch-manipulation'
const BTN_MOD_ON =
  'touch-reach flex-1 h-7 px-1.5 max-[380px]:px-1 rounded bg-[var(--sol-blue)] text-[var(--sol-on-fill)] font-mono text-ui-md select-none touch-manipulation'

const prevent = (e: SyntheticEvent) => e.preventDefault()

const onPress = (act: () => void) => (e: SyntheticEvent) => {
  e.preventDefault()
  e.stopPropagation()
  act()
}

function KeyButtons({ keys, ...handlers }: { keys: KeyDef[] } & ComponentProps<'button'>) {
  return keys.map(key => (
    <button key={key.id} type="button" className={BTN} aria-label={key.ariaLabel} data-key={key.id} onContextMenu={prevent} {...handlers}>
      {key.label}
    </button>
  ))
}

export function TerminalKeyBar({
  sendInput,
  resolveInput,
  modifiers,
  onModifierChange,
  onOpenCompose,
  onOpenCopy,
}: {
  sendInput: (data: string) => void
  resolveInput?: (key: TerminalKeyBarKey, fallback: string) => string
  modifiers: Modifiers
  onModifierChange: (m: Modifiers) => void
  onOpenCompose?: () => void
  onOpenCopy: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const repeatTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const repeatInterval = useRef<ReturnType<typeof setInterval>>(undefined)
  const suppressClick = useRef(false)
  const suppressTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const clearRepeat = () => {
    clearTimeout(repeatTimer.current)
    clearInterval(repeatInterval.current)
  }

  const activateKey = (key: KeyDef) => sendInput(resolveInput?.(key.id, key.seq) ?? key.seq)
  const keyOf = (e: SyntheticEvent<HTMLButtonElement>) => ALL_KEYS.find(key => key.id === e.currentTarget.dataset.key)!

  const handleTouchStart = (e: TouchEvent<HTMLButtonElement>) => {
    const key = keyOf(e)
    e.preventDefault()
    clearTimeout(suppressTimer.current)
    suppressClick.current = true
    activateKey(key)
    if (key.repeatable) {
      clearRepeat()
      repeatTimer.current = setTimeout(() => {
        repeatInterval.current = setInterval(() => activateKey(key), 80)
      }, 400)
    }
  }

  const handleTouchEnd = (e: TouchEvent<HTMLButtonElement>) => {
    e.preventDefault()
    clearRepeat()
    clearTimeout(suppressTimer.current)
    suppressTimer.current = setTimeout(() => { suppressClick.current = false }, 500)
  }

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (suppressClick.current) {
      e.preventDefault()
      suppressClick.current = false
      clearTimeout(suppressTimer.current)
      return
    }
    activateKey(keyOf(e))
  }

  const keyHandlers = { onClick: handleClick, onTouchStart: handleTouchStart, onTouchEnd: handleTouchEnd, onTouchCancel: handleTouchEnd }

  useEffect(() => () => {
    clearTimeout(repeatTimer.current)
    clearInterval(repeatInterval.current)
    clearTimeout(suppressTimer.current)
  }, [])

  return (
    <div
      {...nativeContextMenuDisabledProps}
      className="bg-(--sol-editor-bg) border-t border-(--sol-border)"
      style={{ paddingBottom: 'calc(var(--kb-safe-bottom, env(safe-area-inset-bottom)) / 2)' }}
      role="toolbar"
      aria-label="Terminal key bar"
      onMouseDown={prevent}
    >
      <div className="flex gap-1 px-2 py-1">
        <KeyButtons keys={PRIMARY_KEYS} {...keyHandlers} />
        <button
          type="button"
          className={BTN}
          aria-label="Open compose (type, paste, or record)"
          onPointerDown={onPress(() => onOpenCompose?.())}
          onContextMenu={prevent}
        >
          <span className="inline-flex items-center justify-center">
            <SquarePen size={14} />
          </span>
        </button>
        <button
          type="button"
          className={BTN}
          aria-label="Copy terminal text"
          onClick={onOpenCopy}
          onContextMenu={prevent}
        >
          <span className="inline-flex items-center justify-center">
            <Copy size={14} />
          </span>
        </button>
        <button
          type="button"
          className={BTN}
          aria-controls="terminal-keybar-secondary"
          aria-expanded={expanded}
          aria-label={expanded ? 'Hide more terminal keys' : 'Show more terminal keys'}
          onPointerDown={onPress(() => setExpanded(!expanded))}
          onContextMenu={prevent}
        >
          <span
            className="inline-flex items-center justify-center"
            style={{ transform: expanded ? 'rotate(90deg)' : undefined }}
          >
            <Ellipsis size={14} />
          </span>
        </button>
      </div>
      <div
        id="terminal-keybar-secondary"
        className="overflow-hidden transition-[max-height] duration-150 ease-out"
        aria-hidden={!expanded}
        style={{ maxHeight: expanded ? 36 : 0 }}
      >
        <div className="flex gap-1 px-2 py-1 items-center" hidden={!expanded}>
          {MODIFIERS.map(({ id, label, ariaLabel }) => (
            <button
              key={id}
              type="button"
              className={modifiers[id] ? BTN_MOD_ON : BTN}
              aria-label={ariaLabel}
              aria-pressed={modifiers[id]}
              onPointerDown={onPress(() => onModifierChange({ ...modifiers, [id]: !modifiers[id] }))}
              onContextMenu={prevent}
            >
              {label}
            </button>
          ))}
          <KeyButtons keys={SECONDARY_KEYS} {...keyHandlers} />
        </div>
      </div>
    </div>
  )
}
