// The line above the messages: the prompt that the visible text answers, the way to the one
// before and after it, and the list of all.
import { useEffect, useRef } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, LoaderCircle } from 'lucide-react'
import { promptLabel, type Prompt } from './promptNav'

export interface PromptBarProps {
  /** The oldest first. */
  prompts: Prompt[]
  /** By key; null when it is not loaded. */
  current: string | null
  hasOlder: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onChoose: (key: string) => void
  /** Null when there is none. */
  onPrevious: (() => void) | null
  onNext: (() => void) | null
  /** An older prompt is on its way. */
  waiting: boolean
}

export function PromptBar({ prompts, current, hasOlder, open, onOpenChange, onChoose, onPrevious, onNext, waiting }: PromptBarProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const shown = prompts.find(({ key }) => key === current)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current!.contains(e.target as Node)) onOpenChange(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, onOpenChange])

  const focusToggle = () => toggleRef.current?.focus({ preventScroll: true })

  return (
    <div
      ref={rootRef}
      className="chat-prompt-bar shrink-0"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        e.stopPropagation()
        onOpenChange(false)
        focusToggle()
      }}
    >
      <div className="chat-column flex items-center h-full px-2">
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={open}
          aria-label={shown ? `Your prompts. Now: ${promptLabel(shown)}` : 'Your prompts'}
          onClick={() => onOpenChange(!open)}
          className="chat-prompt-toggle flex-1 min-w-0 h-full flex items-center gap-1.5 px-1 text-ui-md cursor-pointer"
        >
          <ChevronDown size={13} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{shown ? promptLabel(shown) : 'Your prompts'}</span>
        </button>
        <button type="button" aria-label="Previous prompt" aria-busy={waiting} disabled={!onPrevious} onClick={onPrevious ?? undefined} className="chat-prompt-step">
          {waiting ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={15} aria-hidden="true" />}
        </button>
        <button type="button" aria-label="Next prompt" disabled={!onNext} onClick={onNext ?? undefined} className="chat-prompt-step">
          <ArrowDown size={15} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <PromptList prompts={prompts} current={current} hasOlder={hasOlder} onChoose={(key) => { onChoose(key); focusToggle() }} />
      )}
    </div>
  )
}

function PromptList({ prompts, current, hasOlder, onChoose }: Pick<PromptBarProps, 'prompts' | 'current' | 'hasOlder' | 'onChoose'>) {
  const listRef = useRef<HTMLDivElement>(null)
  // The place at the opening. After that the list is the user's, also when older ones come.
  useEffect(() => {
    listRef.current!.querySelector<HTMLElement>('[aria-current]')?.scrollIntoView({ block: 'center' })
    listRef.current!.focus({ preventScroll: true })
  }, [])

  return (
    // Reversed, as the messages are: older prompts come in at the top and move nothing.
    <div ref={listRef} tabIndex={-1} role="group" aria-label="Your prompts" className="chat-prompt-list flex flex-col-reverse">
      <div className="mb-auto">
        {hasOlder && <div role="status" className="px-2.5 py-1.5 text-ui-sm">Loading earlier prompts…</div>}
        {!hasOlder && prompts.length === 0 && <div className="px-2.5 py-1.5 text-ui-sm">No prompts</div>}
        {prompts.map(prompt => (
          <button
            key={prompt.key}
            type="button"
            aria-current={prompt.key === current || undefined}
            onClick={() => onChoose(prompt.key)}
            className="chat-prompt-row w-full flex items-center gap-3 px-2.5 text-ui-md text-left cursor-pointer"
          >
            <span className="flex-1 min-w-0 truncate">{promptLabel(prompt)}</span>
            {prompt.ts && <time dateTime={prompt.ts} className="shrink-0 text-ui-sm">{shortTime(new Date(prompt.ts))}</time>}
          </button>
        ))}
      </div>
    </div>
  )
}

/** The time of a prompt of today, the day of an older one. */
function shortTime(date: Date): string {
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
    : date.toLocaleDateString([], { day: 'numeric', month: 'short' })
}
