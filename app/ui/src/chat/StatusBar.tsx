import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { BackgroundList } from './BackgroundList'
import { ModelPanel } from './ModelPanel'
import { fitStatusBar } from './statusBarFit'
import { StatusPanel } from './StatusPanel'
import type { SessionContext } from './transcript'

const LOW_PERCENT = 20
const URGENT_PERCENT = 10

const PROBE = '0'.repeat(20)

function levelOf(left: number | null | undefined): 'low' | 'urgent' | undefined {
  if (left == null || left > LOW_PERCENT) return undefined
  return left > URGENT_PERCENT ? 'low' : 'urgent'
}

function useRoom() {
  const bar = useRef<HTMLDivElement>(null)
  const probe = useRef<HTMLSpanElement>(null)
  const [room, setRoom] = useState({ columns: Infinity, twoRows: false })
  useLayoutEffect(() => {
    const measure = () => {
      const { width } = probe.current!.getBoundingClientRect()
      if (width === 0) return // Not on the screen.
      const { paddingLeft, paddingRight, flexDirection } = getComputedStyle(bar.current!)
      const inner = bar.current!.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
      const next = { columns: Math.floor((inner * PROBE.length) / width), twoRows: flexDirection === 'column' }
      setRoom(now => (now.columns === next.columns && now.twoRows === next.twoRows ? now : next))
    }
    measure()
    // The probe has another width when the font arrives.
    const observer = new ResizeObserver(measure)
    observer.observe(bar.current!)
    observer.observe(probe.current!)
    return () => observer.disconnect()
  }, [])
  return { bar, probe, room }
}

interface StatusBarProps {
  handle: string
  context: SessionContext | undefined
  isIdle: boolean
  ended?: boolean
  onShowChanges: (folder: string) => void
  onRefused: () => void
}

export function StatusBar({ handle, context = {}, isIdle, ended = false, onShowChanges, onRefused }: StatusBarProps) {
  const [panel, setPanel] = useState<{ part: 'model' | 'background'; opener: HTMLElement } | null>(null)
  if (ended && panel) setPanel(null)
  const close = useCallback(() => setPanel(null), [])
  const toggle = (part: 'model' | 'background') => ({
    'data-part': part,
    title: texts[part] === whole[part] ? undefined : whole[part],
    'aria-expanded': panel?.part === part,
    disabled: ended,
    onClick: (e: MouseEvent<HTMLButtonElement>) => setPanel(panel?.part === part ? null : { part, opener: e.currentTarget }),
  })
  const { bar, probe, room } = useRoom()
  const { mode, place, tokens } = context
  const texts = fitStatusBar(context, room.columns, room.twoRows)
  const whole = fitStatusBar(context, Infinity, room.twoRows)
  return (
    <div className="relative">
      {panel?.part === 'model' && (
        <StatusPanel label="Model and effort" opener={panel.opener} onClose={close}>
          <ModelPanel handle={handle} model={context.model} effort={context.effort} isIdle={isIdle} onDone={close} onRefused={onRefused} />
        </StatusPanel>
      )}
      {panel?.part === 'background' && texts.background && (
        <StatusPanel label="Background work" opener={panel.opener} onClose={close}>
          <BackgroundList running={context.running ?? []} />
        </StatusPanel>
      )}
      <div ref={bar} data-testid="chat-status-bar" className="chat-status-bar">
        <span ref={probe} aria-hidden="true" className="chat-status-probe">{PROBE}</span>
        <div className="chat-status-row">
          {place && (
            <button type="button" className="chat-status-place" aria-label={`Show changes in ${texts.folder}`} title={['Show the changes', place.path, place.branch].filter(Boolean).join('\n')} onClick={() => onShowChanges(place.path)}>
              <span data-part="folder">{texts.folder}</span>
              {texts.branch && <>{' '}<span data-part="branch">{texts.branch}</span></>}
            </button>
          )}
          {texts.context && <span data-part="context" data-level={levelOf(tokens?.left)}>{texts.context}</span>}
        </div>
        <div className="chat-status-row">
          {texts.model && (
            <button type="button" {...toggle('model')} aria-label={`Change the model: ${whole.model}`}>{texts.model}</button>
          )}
          {mode && <span data-part="mode" data-tone={mode.tone}>{texts.mode}</span>}
          {texts.background && <button type="button" {...toggle('background')} aria-label={`Show what runs: ${whole.background}`}>{texts.background}</button>}
        </div>
      </div>
    </div>
  )
}
