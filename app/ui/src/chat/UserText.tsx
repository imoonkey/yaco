import { memo, useLayoutEffect, useRef, useState } from 'react'
import { Image } from 'lucide-react'
import { fullTime } from './time'
import { IMAGE_MARK } from './transcript'

const FOLD_CHARS = 600
const FOLD_LINES = 8

const isLong = (text: string): boolean => text.length > FOLD_CHARS || text.split('\n').length > FOLD_LINES

const withImageLabels = (text: string) => text.split(IMAGE_MARK).map((part, i) => (i % 2 === 0
  ? part
  : <span key={i} className="chat-image-mark"><Image size={12} aria-hidden="true" />{part.slice(1, -1)}</span>))

export const UserText = memo(function UserText({ id, text, ts, open, onToggle, dimmed = false }: {
  id: string
  text: string
  ts?: string | null
  open: boolean
  onToggle: (ids: string[], open: boolean) => void
  dimmed?: boolean
}) {
  const long = isLong(text)
  const fold = useRef<HTMLDivElement>(null)
  /** In a wide chat a long text can fit. */
  const [isCut, setIsCut] = useState(true)
  useLayoutEffect(() => {
    if (!long || open) return
    const element = fold.current!
    const measure = () => { if (element.clientHeight > 0) setIsCut(element.scrollHeight > element.clientHeight + 1) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [long, open, text])
  return (
    <div className="w-full flex flex-col items-end" data-disclosure>
      <div className="chat-bubble" data-chat-kind={dimmed ? undefined : 'user'} title={ts ? fullTime(ts) : undefined} style={dimmed ? { opacity: 0.6 } : undefined}>
        <div ref={fold} className={long && !open ? 'chat-fold' : undefined}>{withImageLabels(text)}</div>
      </div>
      {long && (open || isCut) && (
        <button type="button" aria-expanded={open} onClick={() => onToggle([id], !open)} className="chat-fold-button text-ui-md cursor-pointer">
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  )
})
