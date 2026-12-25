import { useEffect, useRef, useState } from 'react'

const CLOCK_PILL = { backgroundColor: 'var(--sol-base02)', color: 'var(--sol-base2)', boxShadow: 'var(--elevation-1)' }

export function Clock({ onPulse }: { onPulse?: (type: 'light' | 'strong') => void }) {
  const [now, setNow] = useState(() => new Date())
  const lastPulseMinRef = useRef(-1)

  useEffect(() => {
    // To the next full minute each time: a timer does not count the sleep of the machine.
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      clearTimeout(timer)
      const time = new Date()
      setNow(time)
      timer = setTimeout(tick, 60_000 - (time.getTime() % 60_000))
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])

  useEffect(() => {
    if (!onPulse) return
    const m = now.getMinutes()
    if (m === lastPulseMinRef.current) return
    if (document.visibilityState !== 'visible') return

    if (m === 0 || m === 30) {
      lastPulseMinRef.current = m
      onPulse('strong')
    } else if (m === 15 || m === 45) {
      lastPulseMinRef.current = m
      onPulse('light')
    }
  }, [now, onPulse])

  const weekday = now.toLocaleDateString('en-US', { weekday: 'short' })
  const monthDay = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const dateStr = `${weekday} ${monthDay}`

  return (
    <span className="flex items-center gap-1.5">
      <span className="text-ui-lg tracking-tight" style={{ color: 'var(--sol-text-dim)' }}>{dateStr}</span>
      <span
        className="text-ui-lg tabular-nums rounded-lg px-2.5 py-0.5"
        style={CLOCK_PILL}
      >
        {now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </span>
    </span>
  )
}
