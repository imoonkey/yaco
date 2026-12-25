import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { writeTextToClipboard } from '../lib/clipboard'
import { toLf } from '../lib/lineEnds'
import { isImeKey } from '../lib/typing'
import { useIsMobile } from '../hooks/useIsMobile'
import type { Quote } from './context'

const BUTTON = 'chat-plain-button h-8 px-3 text-ui-md cursor-pointer'

export interface Picked { text: string; before: string }

const count = (text: string, part: string): number => text.split(part).length - 1

/** Which of the source `lines` has the `text` that comes after `before` on the page. */
function lineIn(lines: string[], before: string, text: string): number {
  if (/^ {0,3}(```|~~~)/.test(lines[0]!)) return 1 + count(before, '\n')
  let nth = count(before, text)
  return Math.max(0, lines.findIndex(line => (nth -= count(line, text)) < 0))
}

/** Text that is not saved yet, for each pane and file: the pane goes away with a look at another tab. */
const kept = new Map<string, string>()

/** A comment on one block of the preview. The block stays the same element while others change. */
export function PreviewComment({ block, picked, html, content, filePath, keepKey, onComment, onQuote, onClose }: {
  block: HTMLElement
  /** What the user selected in it, in place of the complete block. */
  picked: Picked | null
  html: string
  content: string
  filePath: string
  keepKey: string
  onComment: (content: string, line: number, comment: string) => string | null
  onQuote?: Quote | null
  onClose: () => void
}) {
  const [text, setText] = useState(() => kept.get(keepKey) ?? '')
  const [shown, setShown] = useState({ isGone: false, first: 0 })
  const { isGone, first } = shown
  const isMobile = useIsMobile()
  const boxRef = useRef<HTMLTextAreaElement>(null)
  // Only in an effect or an event: the preview moves the lines of a block after the render.
  const linesOf = () => ({ first: Number(block.dataset.sourceLineStart), last: Number(block.dataset.sourceLineEnd) })

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShown({ isGone: !block.isConnected, first: Number(block.dataset.sourceLineStart) })
  }, [block, html, content])

  useEffect(() => {
    boxRef.current?.focus({ preventScroll: true })
    block.toggleAttribute('data-commented', true)
    const scroller = block.closest('.markdown-preview')
    const show = () => block.scrollIntoView({ block: 'nearest' })
    // The box and the keyboard of a phone take room from the text.
    const ro = new ResizeObserver(show)
    if (scroller) ro.observe(scroller)
    return () => { ro.disconnect(); block.toggleAttribute('data-commented', false) }
  }, [block])

  const close = () => {
    kept.delete(keepKey)
    onClose()
  }
  const save = () => {
    if (!text.trim() || isGone) return
    const problem = onComment(content, linesOf().last, text)
    if (problem) toast.error(problem)
    else close()
  }
  const withSource = (mark: string): string => {
    const { first, last } = linesOf()
    const lines = toLf(content).split('\n').slice(first - 1, last)
    const quoted = picked ? picked.text.split('\n') : lines
    const at = picked ? lineIn(lines, picked.before, quoted[0]!) : 0
    return `${filePath}:${first + at}\n${quoted.map(line => `${mark}${line}`).join('\n')}`
  }
  const copy = async () => {
    if (await writeTextToClipboard(withSource(''))) toast.success('Copied with its source')
    else toast.error('Copy failed')
  }
  const toSession = () => {
    onQuote?.send(`${withSource('> ')}\n${text.trim()}`)
    close()
  }

  return (
    <div className="shrink-0 flex flex-col gap-2 p-2" style={{ borderTop: '1px solid var(--sol-border)', backgroundColor: 'var(--sol-editor-bg)' }}>
      {isGone && <div role="status" className="text-ui-md" style={{ color: 'var(--sol-warning)' }}>This paragraph changed. Point at one and choose Comment again.</div>}
      <textarea
        ref={boxRef}
        aria-label="Comment"
        placeholder={`Comment on line ${first}`}
        rows={2}
        value={text}
        onChange={event => { setText(event.target.value); kept.set(keepKey, event.target.value) }}
        onKeyDown={event => {
          if (isImeKey(event.nativeEvent)) return
          // As in the composer: on a phone Enter makes a new line.
          if (event.key === 'Enter' && !event.shiftKey && (!isMobile || event.metaKey || event.ctrlKey)) { event.preventDefault(); save() }
          if (event.key === 'Escape' && !text.trim()) { event.stopPropagation(); close() }
        }}
        className="preview-comment-box text-ui-xl"
      />
      <div className="flex items-center gap-2">
        <button type="button" className={BUTTON} onClick={() => void copy()} disabled={isGone} title="Copy with the file name and the line">Copy</button>
        <span className="flex-1" />
        <button type="button" className={BUTTON} onClick={close}>Cancel</button>
        {onQuote && <button type="button" className={`${BUTTON} min-w-0 max-w-40 truncate`} onClick={toSession} disabled={isGone} title={`Quote it in the input of ${onQuote.session}`}>To {onQuote.session}</button>}
        <button type="button" className="chat-primary-button h-8 px-3 text-ui-md cursor-pointer" onClick={save} disabled={!text.trim() || isGone}>Save comment</button>
      </div>
    </div>
  )
}
