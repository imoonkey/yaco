import type { CapabilityState, InteractionState } from '../hooks/useVoice'
import { LoaderCircle, Mic, Square } from 'lucide-react'
import { KEYS, withKeys } from '../lib/keys'

type Visual = 'ready' | 'recording' | 'processing'

const VISUAL: Partial<Record<InteractionState, Visual>> = {
  recording: 'recording', requesting_permission: 'processing', transcribing: 'processing',
}

const LABEL: Record<Visual, string> = {
  recording: 'Stop recording', processing: 'Voice processing', ready: 'Start voice recording',
}

type VoiceControlProps = {
  capability: CapabilityState
  state: InteractionState
  onRecord: () => void
  onStop: () => void
}

export function VoiceButton({ capability, state, onRecord, onStop, canRecord = true, disabled, size, className, styles }: VoiceControlProps & {
  canRecord?: boolean
  disabled?: boolean
  size: number
  className?: string
  styles: Partial<Record<Visual, React.CSSProperties>>
}) {
  const visual = VISUAL[state] ?? 'ready'
  return (
    <button
      className={className}
      style={styles[visual]}
      onMouseDown={e => e.preventDefault()} // The focused input keeps the focus and the keyboard.
      onClick={() => { if (visual === 'recording') onStop(); else if (visual === 'ready') onRecord() }}
      disabled={disabled || (visual === 'ready' && !canRecord)}
      aria-label={LABEL[visual]}
      title={capability.status === 'unavailable' ? capability.message : withKeys(LABEL[visual], KEYS.voice)}
      aria-busy={visual === 'processing'}
    >
      {visual === 'processing'
        ? <LoaderCircle size={size} aria-hidden="true" style={{ animation: 'spinner 0.8s linear infinite' }} />
        : visual === 'recording'
          ? <Square size={12} aria-hidden="true" fill="currentColor" />
          : <Mic size={size} aria-hidden="true" />}
    </button>
  )
}

const BASE_STYLE: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 24,
  padding: 0,
  fontSize: 'var(--text-ui-sm)',
  borderRadius: 'calc(6px * var(--round))',
  border: 'none',
  cursor: 'pointer',
  touchAction: 'manipulation',
  lineHeight: 1,
  whiteSpace: 'nowrap',
  transition: 'all 120ms cubic-bezier(0.2, 0, 0, 1)',
}

const STYLES: Record<Visual, React.CSSProperties> = {
  ready: { ...BASE_STYLE, background: 'var(--sol-subtle-bg)', color: 'var(--sol-base01)' },
  recording: {
    ...BASE_STYLE,
    background: 'color-mix(in srgb, var(--sol-red) 15%, transparent)',
    color: 'var(--sol-red)',
    animation: 'recording-scale 1.2s ease-in-out infinite',
  },
  processing: { ...BASE_STYLE, background: 'var(--sol-subtle-bg)', color: 'var(--sol-text)', cursor: 'default' },
}

export function VoiceControl(props: VoiceControlProps) {
  return <VoiceButton {...props} size={14} styles={STYLES} />
}
