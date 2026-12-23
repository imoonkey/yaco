// Dictation controls of the composer. They show the one voice of the app, so each
// composer shows the same take; one of another session is shown with its name.
import { Check, LoaderCircle, Mic, X } from 'lucide-react'
import type { MouseEvent } from 'react'
import type { InteractionState } from '../hooks/useVoice'

export interface ChatVoice {
  available: boolean
  state: InteractionState
  elapsedMs: number
  /** The session of the chat take under way; null when there is none. */
  session: string | null
  failure: { session: string; message: string; retryable: boolean } | null
  onRecord: (session: string) => void
  onStop: () => void
  /** Drop the take or its failure. */
  onDiscard: () => void
  onRetry: () => void
}

/** The input keeps or lacks the focus as before the tap, and so does a phone keyboard. */
const keepFocus = (e: MouseEvent) => e.preventDefault()

/** Starts a take, and ends it from the same place. */
export function MicButton({ voice, handle }: { voice: ChatVoice; handle: string }) {
  if (voice.session === null) {
    return (
      <button type="button" onMouseDown={keepFocus} onClick={() => voice.onRecord(handle)} aria-label="Dictate" title="Dictate" className="chat-round-button" data-variant="mic">
        <Mic size={16} aria-hidden="true" />
      </button>
    )
  }
  const recording = voice.state === 'recording'
  return (
    <button type="button" onMouseDown={keepFocus} onClick={voice.onStop} disabled={!recording} aria-label="Finish recording" title="Finish recording" className="chat-round-button" data-variant="finish">
      {recording
        ? <Check size={16} aria-hidden="true" />
        : <LoaderCircle size={14} aria-hidden="true" style={{ animation: 'voice-spin 0.8s linear infinite' }} />}
    </button>
  )
}

const TAKE_LABEL: Partial<Record<InteractionState, string>> = {
  requesting_permission: 'Starting…', recording: 'Recording', transcribing: 'Transcribing…',
}

export function TakeStatus({ voice, handle }: { voice: ChatVoice; handle: string }) {
  const seconds = Math.floor(voice.elapsedMs / 1000)
  const other = voice.session === handle ? '' : ` for ${voice.session}`
  return (
    <div className="flex-1 min-w-0 flex items-center gap-1.5 text-ui-md" style={{ color: 'var(--sol-text)' }}>
      <button type="button" onMouseDown={keepFocus} onClick={voice.onDiscard} aria-label="Cancel recording" title="Cancel recording" className="chat-round-button -ml-2" data-variant="mic">
        <X size={16} aria-hidden="true" />
      </button>
      {voice.state === 'recording' && (
        <>
          <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: 'var(--sol-red)', animation: 'voice-pulse 1.2s ease-in-out infinite' }} />
          <span role="timer" className="tabular-nums shrink-0" style={{ color: 'var(--sol-red)' }}>
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
          </span>
        </>
      )}
      <span role="status" className="truncate">{TAKE_LABEL[voice.state]}{other}</span>
    </div>
  )
}

export function TakeFailure({ voice, handle }: { voice: ChatVoice; handle: string }) {
  if (!voice.failure) return null
  const { session, message, retryable } = voice.failure
  return (
    <div role="alert" className="flex items-center gap-2 pl-3 pr-1.5 text-ui-md" style={{ color: 'var(--sol-status-error)' }}>
      <span className="flex-1 min-w-0">{session === handle ? message : `${session}: ${message}`}</span>
      {retryable && (
        <button type="button" onMouseDown={keepFocus} onClick={voice.onRetry} className="h-8 px-2 font-medium underline cursor-pointer">Retry</button>
      )}
      <button type="button" onMouseDown={keepFocus} onClick={voice.onDiscard} aria-label="Dismiss voice error" title="Dismiss" className="chat-round-button" data-variant="mic">
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  )
}
