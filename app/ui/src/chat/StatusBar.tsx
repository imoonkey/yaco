import { useCallback, useLayoutEffect, useRef, useState } from 'react'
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
  onShowChanges: (folder: string) => void
  onRefused: () => void
}

export function StatusBar({ handle, context = {}, isIdle, onShowChanges, onRefused }: StatusBarProps) {
  const [opener, setOpener] = useState<HTMLElement | null>(null)
  const close = useCallback(() => setOpener(null), [])
  const { bar, probe, room } = useRoom()
  const { mode, place, tokens } = context
  const texts = fitStatusBar(context, room.columns, room.twoRows)
  const whole = fitStatusBar(context, Infinity, room.twoRows)
  const titleOf = (name: 'model' | 'background') => (texts[name] === whole[name] ? undefined : whole[name])
  return (
    <div className="relative">
      {opener && (
        <StatusPanel label="Model and effort" opener={opener} onClose={close}>
          <ModelPanel handle={handle} model={context.model} effort={context.effort} isIdle={isIdle} onDone={close} onRefused={onRefused} />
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
            <button type="button" data-part="model" title={titleOf('model')} aria-label={`Change the model: ${whole.model}`} aria-expanded={opener !== null} onClick={e => setOpener(opener ? null : e.currentTarget)}>{texts.model}</button>
          )}
          {mode && <span data-part="mode" data-tone={mode.tone}>{texts.mode}</span>}
          {texts.background && <span data-part="background" title={titleOf('background')}>{texts.background}</span>}
        </div>
      </div>
    </div>
  )
}
