import { Copy } from 'lucide-react'
import type { ChatLogRef } from '../hooks/useApi'
import { copy } from './textControls'
import { ShowAll } from './ShowAll'
import { cutAtGap, useWholeText } from './wholeText'

export interface CutText {
  text: string
  isCut?: true
  log: ChatLogRef | null
  /** Of the item that has the text. */
  itemKey: string
}

export function ToolText({ label, isError, text, ...source }: CutText & { label: 'Input' | 'Result'; isError?: boolean }) {
  const whole = useWholeText({ text, ...source }, label === 'Input' ? 'input' : 'text')
  const [head, tail] = whole.load ? cutAtGap(whole.text) : [whole.text, '']
  return (
    <div className="chat-code">
      <pre className="chat-tool-text" aria-label={label} data-error={isError || undefined}>
        {head || '(no output)'}{whole.load && <ShowAll {...whole} />}{tail}
      </pre>
      {text && (
        <button type="button" className="chat-copy" aria-label={`Copy ${label.toLowerCase()}`} onClick={e => void (whole.load ? whole.load(e.currentTarget).then(copy, () => {}) : copy(whole.text))}>
          <Copy size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}
