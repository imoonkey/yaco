import type { ChatOwner } from '../chat/sessionStore'

// `editor` and `terminal` takes go through the compose tray to a pane. A `chat` take has no tray
// and no pane: its text goes into the draft of `owner`.
export type VoiceSurface = 'editor' | 'terminal' | 'chat'

export interface VoiceTargetContext {
  surface: VoiceSurface
  filePath?: string
  owner?: ChatOwner
  // Only RETARGET changes it, not a new active pane.
  instanceId?: string
}

export interface TakeFailure {
  target: VoiceTargetContext
  message: string
  /** The audio is there, so `RETRY` can transcribe it again. */
  retryable: boolean
}

export type InteractionState =
  | 'idle'
  | 'requesting_permission'
  | 'recording'
  | 'transcribing'
  | 'composing'
  | 'recoverable'
  | 'error'

// A chat take always ends in `idle`, because its draft is not here; `failure` says what went wrong.
// `targetLost` stays through all phases, because it blocks the Insert at the end.
export type VoicePhase =
  | { phase: 'idle'; failure: TakeFailure | null }
  | { phase: 'requesting_permission'; target: VoiceTargetContext; runId: number; targetLost: boolean }
  | { phase: 'recording'; target: VoiceTargetContext; runId: number; targetLost: boolean }
  | { phase: 'transcribing'; target: VoiceTargetContext; runId: number; targetLost: boolean }
  | { phase: 'composing'; target: VoiceTargetContext; targetLost: boolean; notice: string | null }
  | { phase: 'error'; target: VoiceTargetContext; message: string; targetLost: boolean }

// An event with another `runId` is stale and is dropped. TARGET_LOST comes from an effect that sees
// the live phase, so it needs none.
export type VoiceEvent =
  | { type: 'OPEN'; target: VoiceTargetContext }
  | { type: 'START_RECORD'; target: VoiceTargetContext; runId: number }
  | { type: 'RETARGET'; target: VoiceTargetContext }
  | { type: 'PERMISSION_GRANTED'; runId: number }
  | { type: 'PERMISSION_DENIED'; message: string; runId: number }
  | { type: 'STOP'; runId: number }
  | { type: 'TRANSCRIBED'; runId: number }
  | { type: 'NO_SPEECH'; message: string; runId: number }
  | { type: 'FAIL'; message: string; runId: number; retryable?: boolean }
  | { type: 'RETRY'; runId: number }
  | { type: 'TARGET_LOST' }
  | { type: 'CONFIRM' }
  | { type: 'COPY' }
  | { type: 'DISCARD' }

export interface VoiceReducerState {
  phase: VoicePhase
  runCounter: number
}

const IDLE: VoicePhase = { phase: 'idle', failure: null }

export const INITIAL_STATE: VoiceReducerState = {
  phase: IDLE,
  runCounter: 0,
}

// Only the hook makes run ids, so a START_RECORD that is dropped here cannot shift them.
function beginRun(
  target: VoiceTargetContext,
  targetLost: boolean,
  runId: number,
): VoiceReducerState {
  return { runCounter: runId, phase: { phase: 'requesting_permission', target, runId, targetLost } }
}

function failed(
  phase: { target: VoiceTargetContext; targetLost: boolean }, message: string, retryable: boolean,
): VoicePhase {
  const { target, targetLost } = phase
  return target.surface === 'chat'
    ? { phase: 'idle', failure: { target, message, retryable } }
    : { phase: 'error', target, message, targetLost }
}

export function voiceReducer(state: VoiceReducerState, event: VoiceEvent): VoiceReducerState {
  const { phase } = state

  switch (event.type) {
    case 'OPEN':
      if (phase.phase !== 'idle') return state
      return { ...state, phase: { phase: 'composing', target: event.target, targetLost: false, notice: null } }

    case 'START_RECORD':
      if (phase.phase === 'idle') return beginRun(event.target, false, event.runId)
      if (phase.phase === 'composing' || phase.phase === 'error') {
        return beginRun(phase.target, phase.targetLost, event.runId)
      }
      return state

    case 'RETARGET':
      // Safe also during a recording: the target counts only at the Insert.
      if (phase.phase === 'idle') return state
      return { ...state, phase: { ...phase, target: event.target, targetLost: false } }

    case 'PERMISSION_GRANTED':
      if (phase.phase !== 'requesting_permission' || event.runId !== phase.runId) return state
      return {
        ...state,
        phase: {
          phase: 'recording',
          target: phase.target,
          runId: phase.runId,
          targetLost: phase.targetLost,
        },
      }

    case 'PERMISSION_DENIED':
      if (phase.phase !== 'requesting_permission' || event.runId !== phase.runId) return state
      return { ...state, phase: failed(phase, event.message, false) }

    case 'STOP':
      if (phase.phase !== 'recording' || event.runId !== phase.runId) return state
      return { ...state, phase: { phase: 'transcribing', target: phase.target, runId: phase.runId, targetLost: phase.targetLost } }

    case 'TRANSCRIBED':
      if (phase.phase !== 'transcribing' || event.runId !== phase.runId) return state
      if (phase.target.surface === 'chat') return { ...state, phase: IDLE }
      return { ...state, phase: { phase: 'composing', target: phase.target, targetLost: phase.targetLost, notice: null } }

    case 'NO_SPEECH':
      if (phase.phase !== 'transcribing' || event.runId !== phase.runId) return state
      if (phase.target.surface === 'chat') return { ...state, phase: failed(phase, event.message, false) }
      return { ...state, phase: { phase: 'composing', target: phase.target, targetLost: phase.targetLost, notice: event.message } }

    case 'FAIL':
      if (
        phase.phase !== 'requesting_permission' &&
        phase.phase !== 'recording' &&
        phase.phase !== 'transcribing'
      ) return state
      if (event.runId !== phase.runId) return state
      return { ...state, phase: failed(phase, event.message, event.retryable ?? false) }

    case 'RETRY':
      if (phase.phase === 'idle' && phase.failure?.retryable) {
        return {
          runCounter: event.runId,
          phase: { phase: 'transcribing', target: phase.failure.target, runId: event.runId, targetLost: false },
        }
      }
      if (phase.phase !== 'error') return state
      return {
        runCounter: event.runId,
        phase: { phase: 'transcribing', target: phase.target, runId: event.runId, targetLost: phase.targetLost },
      }

    case 'TARGET_LOST':
      // The SAME state, or the effect that flags this runs forever.
      if (phase.phase === 'idle') return state
      if (phase.targetLost) return state
      return { ...state, phase: { ...phase, targetLost: true } }

    case 'CONFIRM':
      // A failed take must not block the text that is there already.
      if (phase.phase !== 'composing' && phase.phase !== 'error') return state
      return { ...state, phase: IDLE }

    case 'COPY':
      // Copy closes the tray only when the target is gone and Insert is not possible.
      if (phase.phase === 'composing' && phase.targetLost) {
        return { ...state, phase: IDLE }
      }
      return state

    case 'DISCARD':
      // In `idle` it dismisses the failure of a chat take.
      if (phase.phase === 'idle' && !phase.failure) return state
      return { ...state, phase: IDLE }

    default:
      return state
  }
}

export function selectInteractionState(p: VoicePhase): InteractionState {
  if (p.phase === 'composing' && p.targetLost) return 'recoverable'
  return p.phase
}

export function selectTarget(p: VoicePhase): VoiceTargetContext | null {
  return 'target' in p ? p.target : null
}

export function selectErrorMessage(p: VoicePhase): string | null {
  return p.phase === 'error' ? p.message : null
}

export function selectNotice(p: VoicePhase): string | null {
  return p.phase === 'composing' ? p.notice : null
}

export function selectFailure(p: VoicePhase): TakeFailure | null {
  return p.phase === 'idle' ? p.failure : null
}
