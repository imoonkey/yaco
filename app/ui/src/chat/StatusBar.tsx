// The bar below the composer, as the terminal of the agent has it: where it works, which
// model, how much context is left, what it may do, and what runs in the background.
import { useLayoutEffect, useRef, useState } from 'react'
import { fitStatusBar } from './statusBarFit'
import type { SessionContext } from './transcript'

/** Percent left from which the number is a warning, and from which it is urgent. */
const LOW_PERCENT = 20
const URGENT_PERCENT = 10

const PROBE = '0'.repeat(20)

function levelOf(left: number | null | undefined): 'low' | 'urgent' | undefined {
  if (left == null || left > LOW_PERCENT) return undefined
  return left > URGENT_PERCENT ? 'low' : 'urgent'
}

/** How many characters a row has, and whether the style gives the bar two rows. */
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

export function StatusBar({ context = {} }: { context: SessionContext | undefined }) {
  const { bar, probe, room } = useRoom()
  const { mode, place, tokens } = context
  const texts = fitStatusBar(context, room.columns, room.twoRows)
  const whole = fitStatusBar(context, Infinity, room.twoRows)
  const part = (name: 'model' | 'background') => texts[name]
    && <span data-part={name} title={texts[name] === whole[name] ? undefined : whole[name]}>{texts[name]}</span>
  return (
    <div ref={bar} data-testid="chat-status-bar" className="chat-status-bar">
      <span ref={probe} aria-hidden="true" className="chat-status-probe">{PROBE}</span>
      <div className="chat-status-row">
        {place && (
          <span className="chat-status-place" title={[place.path, place.branch].filter(Boolean).join('\n')}>
            <span data-part="folder">{texts.folder}</span>
            {texts.branch && <>{' '}<span data-part="branch">{texts.branch}</span></>}
          </span>
        )}
        {texts.context && <span data-part="context" data-level={levelOf(tokens?.left)}>{texts.context}</span>}
      </div>
      <div className="chat-status-row">
        {part('model')}
        {mode && <span data-part="mode" data-tone={mode.tone}>{texts.mode}</span>}
        {part('background')}
      </div>
    </div>
  )
}
