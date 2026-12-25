import { useState } from 'react'
import { closeMenu } from '../hooks/useApi'
import { errorText } from '../lib/apiError'
import type { OpenMenu } from '../types'
import { OpenTerminal, Reason } from './promptParts'
import { visitTerminal } from './useMenu'

/** What only the terminal can solve: a menu that Chat does not show, or a text in its input box. */
export function TerminalNote({ handle, text, menu, onLook }: { handle: string; text: string | null; menu: OpenMenu | null; onLook: () => Promise<void> }) {
  const [closing, setClosing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = async () => {
    setClosing(true)
    setError(null)
    try {
      await closeMenu(handle)
    } catch (e) {
      setError(errorText(e))
    } finally {
      await onLook()
      setClosing(false)
    }
  }
  const title = menu ? 'A menu or panel is open in Terminal' : text!
  return (
    <div data-testid="chat-terminal-note" className="chat-blocked flex flex-wrap items-center justify-end gap-x-3 gap-y-2 px-3 py-2.5">
      <div role="alert" className="flex-1 basis-60 min-w-0">
        <p className="text-ui-md font-semibold" style={{ color: 'var(--sol-text-dark)' }}>{title}</p>
        {menu && text && <Reason text={text} />}
        {error && <Reason text={`Could not close it: ${error}`} />}
      </div>
      <OpenTerminal primary={!menu?.closes} onOpen={menu ? () => visitTerminal(handle) : undefined} />
      {menu?.closes && (
        <button type="button" disabled={closing} onClick={() => void close()} className="chat-primary-button chat-question-button shrink-0 px-3 text-ui-md font-medium cursor-pointer">
          {closing ? 'Closing…' : 'Close it'}
        </button>
      )}
    </div>
  )
}
