import { useReducer, useEffect, useRef, useCallback, useState } from 'react'
import { API } from './useApi'
import { keepEqual } from '../lib/refresh'
import { writeTextToClipboard } from '../lib/clipboard'
import {
  voiceReducer, INITIAL_STATE,
  selectInteractionState, selectTarget, selectErrorMessage, selectNotice, selectFailure,
  type TakeFailure,
  type VoiceTargetContext, type InteractionState,
} from './voiceStateMachine'
import {
  checkBrowserCapability, startCaptureSession, filenameForMime,
  MAX_RECORDING_SECONDS, type CaptureSession, type PcmCaptureSink,
} from './voiceCapture'
import { createCodexVoiceStream, type CodexVoiceStream } from './codexVoiceStream'

// Re-export shared types so consumers keep importing from './useVoice'
export type { VoiceSurface, VoiceTargetContext, InteractionState, TakeFailure } from './voiceStateMachine'

export type CapabilityState =
  | { status: 'checking' }
  | { status: 'ready'; maxUploadBytes: number }
  | { status: 'unavailable'; reason: 'browser' | 'server'; message: string }

export type VoiceProvider = 'codex' | 'groq'

/** A finished take's text, ready to append to the compose draft. The tray
 *  appends whenever `key` changes (mirrors the editorInsert/terminalSend pattern). */
export interface AppendText {
  text: string
  key: number
}

/** Outcome of a /voice/format call. `ok` is true only when the formatter
 *  actually polished the text (server `formattingStatus: 'formatted'`); a
 *  timeout / server-fallback / network failure is `ok: false` with `text` left
 *  as the best available (the input, or the server's raw fallback). */
export interface FormatResult {
  text: string
  ok: boolean
}

export interface UseVoiceReturn {
  capability: CapabilityState
  availableProviders: VoiceProvider[]
  provider: VoiceProvider | null
  setProvider: (provider: VoiceProvider) => void
  formatterAvailable: boolean
  autoFormat: boolean
  setAutoFormat: (enabled: boolean) => void
  state: InteractionState
  elapsedMs: number
  appendText: AppendText | null
  target: VoiceTargetContext | null
  errorMessage: string | null
  notice: string | null
  /** Why the last chat take gave no text; `retry` and `discard` clear it. */
  failure: TakeFailure | null
  /** Open the tray idle (type / paste) for a surface. */
  open: (ctx: VoiceTargetContext) => void
  /** Start a take. From idle requires `ctx`; from composing/error reuses the
   *  run's current target. Ignored while a take is already in flight. */
  record: (ctx?: VoiceTargetContext) => void
  /** Re-point the open run at another instance (the tray's target selector). */
  retarget: (ctx: VoiceTargetContext) => void
  /** End the current take → transcribe. */
  stop: () => void
  /** Re-send the cached take after a transcription failure; without one, record again. */
  retry: () => void
  /** Run the LLM formatter over arbitrary draft text (the Format button).
   *  Resolves the polished text + whether formatting actually succeeded. */
  format: (text: string) => Promise<FormatResult>
  confirm: (text: string) => void
  copy: (text: string) => void
  discard: () => void
  /** The tray goes away: end its run. A chat take has no tray and goes on. */
  closeTray: () => void
  markTargetLost: () => void
}

type VoiceStatusResponse = {
  enabled: boolean
  providers: Record<VoiceProvider, { available: boolean }>
  formatter: { available: boolean }
  maxUploadBytes: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseVoiceStatus(value: unknown): VoiceStatusResponse | null {
  if (!isRecord(value) || !isRecord(value.providers) || !isRecord(value.formatter)) return null
  const codex = value.providers.codex
  const groq = value.providers.groq
  if (
    typeof value.enabled !== 'boolean' ||
    !isRecord(codex) || typeof codex.available !== 'boolean' ||
    !isRecord(groq) || typeof groq.available !== 'boolean' ||
    typeof value.formatter.available !== 'boolean' ||
    typeof value.maxUploadBytes !== 'number' ||
    !Number.isFinite(value.maxUploadBytes) || value.maxUploadBytes <= 0
  ) return null
  return {
    enabled: value.enabled,
    providers: {
      codex: { available: codex.available },
      groq: { available: groq.available },
    },
    formatter: { available: value.formatter.available },
    maxUploadBytes: value.maxUploadBytes,
  }
}

const STATUS_RETRY_MS = 30_000
/** The longest time that a take waits by itself after a rate limit. */
const MAX_RATE_LIMIT_WAIT_MS = 10_000
const TRANSCRIBE_FAILED = 'Transcription failed. Try again.'
const DEFAULT_MAX_UPLOAD_BYTES = 20_000_000
const TRANSCRIBE_TIMEOUT_MS = 60_000
const FORMAT_TIMEOUT_MS = 30_000
const PROVIDER_STORAGE_KEY = 'yaco.voiceProvider'
const AUTO_FORMAT_STORAGE_KEY = 'yaco.voiceAutoFormat'
const PROVIDER_ORDER: VoiceProvider[] = ['codex', 'groq']

function loadProvider(): VoiceProvider | null {
  try {
    const value = localStorage.getItem(PROVIDER_STORAGE_KEY)
    return value === 'codex' || value === 'groq' ? value : null
  } catch {
    return null
  }
}

function loadAutoFormat(): boolean {
  try {
    return localStorage.getItem(AUTO_FORMAT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function persistPreference(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage may be unavailable in a restricted browser context; the live
    // compose-session preference remains valid even when it cannot persist.
  }
}

function preferencesLocked(phase: InteractionState): boolean {
  return phase === 'requesting_permission' || phase === 'recording' || phase === 'transcribing'
}

function parseRetryAfterMs(value: string | null): number {
  if (!value) return 1000
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const dateMs = Date.parse(value)
  return Number.isFinite(dateMs) ? Math.max(0, dateMs - Date.now()) : 1000
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise(resolve => setTimeout(resolve, ms))
}

type TranscribeResult = { ok: true; text: string } | { ok: false; message: string }

/** The reason that the server gives, as an expired login. */
async function failureOf(res: Response): Promise<{ ok: false; message: string }> {
  const body: unknown = await res.json().catch(() => null)
  return { ok: false, message: isRecord(body) && typeof body.error === 'string' ? body.error : TRANSCRIBE_FAILED }
}

function micFailure(error: unknown): string {
  switch (error instanceof DOMException ? error.name : '') {
    case 'NotAllowedError': return 'Microphone permission denied.'
    case 'NotFoundError': return 'No microphone found.'
    case 'NotReadableError': return 'The microphone is not available. Another app can have it.'
    default: return 'Could not start the recording.'
  }
}

type ActiveTake = {
  readonly runId: number
  readonly provider: VoiceProvider
  readonly stream: CodexVoiceStream | null
  readonly capture: AbortController
  /** The recording ended by itself. */
  ended: boolean
}

/** `onChatText` gets the text of a finished chat take, once. */
export function useVoice(onChatText: (sessionName: string, text: string) => void): UseVoiceReturn {
  const [capability, setCapability] = useState<CapabilityState>(() => {
    const browserCheck = checkBrowserCapability()
    return browserCheck.ok
      ? { status: 'checking' }
      : { status: 'unavailable', reason: 'browser', message: browserCheck.message! }
  })
  const [voiceState, dispatch] = useReducer(voiceReducer, INITIAL_STATE)
  const [elapsedMs, setElapsedMs] = useState(0)
  /** The last run whose recording ended by itself. */
  const [endedRun, setEndedRun] = useState<number | null>(null)
  const [appendText, setAppendText] = useState<AppendText | null>(null)
  const [availableProviders, setAvailableProviders] = useState<VoiceProvider[]>([])
  const [provider, setProviderState] = useState<VoiceProvider | null>(loadProvider)
  const [formatterAvailable, setFormatterAvailable] = useState(false)
  const [autoFormat, setAutoFormatState] = useState(loadAutoFormat)

  const sessionRef = useRef<CaptureSession | null>(null)
  const takeRef = useRef<ActiveTake | null>(null)
  const audioRef = useRef<Blob | null>(null) // cached take, kept for Retry until appended
  const runCounterRef = useRef(0)
  /** The run that is being transcribed. Set at once and not after a render, because the
   *  audio of a recording that ended by itself is there before one. */
  const transcribingRef = useRef<number | null>(null)
  const phaseRef = useRef(voiceState.phase)
  useEffect(() => { phaseRef.current = voiceState.phase })
  const maxUploadBytesRef = useRef(DEFAULT_MAX_UPLOAD_BYTES)
  const stopRef = useRef<() => void>(() => {})
  const mountedRef = useRef(true)
  const providerRef = useRef(provider)
  const autoFormatRef = useRef(autoFormat)
  const endTake = useCallback((take: ActiveTake): void => {
    take.stream?.close()
    take.capture.abort()
    if (takeRef.current === take) takeRef.current = null
  }, [])

  // Capability check: on mount, then again while the server cannot do voice, because it
  // can restart and a login can come later.
  const serverUnavailable = capability.status === 'unavailable' && capability.reason === 'server'
  const [statusCheck, setStatusCheck] = useState(0)
  useEffect(() => {
    if (!serverUnavailable) return
    const check = () => { if (!document.hidden) setStatusCheck(n => n + 1) }
    const id = setInterval(check, STATUS_RETRY_MS)
    document.addEventListener('visibilitychange', check)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', check) }
  }, [serverUnavailable])
  useEffect(() => {
    if (!checkBrowserCapability().ok) return
    let cancelled = false
    const unavailable = (message: string) => setCapability(prev => keepEqual<CapabilityState>(
      prev, { status: 'unavailable', reason: 'server', message },
    ))
    fetch(`${API}/voice/status`)
      .then(res => res.json() as Promise<unknown>)
      .then(value => {
        if (cancelled) return
        const data = parseVoiceStatus(value)
        if (!data) {
          unavailable('Voice service returned an invalid status.')
          return
        }
        const providers = PROVIDER_ORDER.filter(provider => data.providers[provider].available)
        const preferred = providerRef.current ?? loadProvider()
        const selected = preferred && providers.includes(preferred) ? preferred : providers[0] ?? null

        setAvailableProviders(prev => keepEqual(prev, providers))
        providerRef.current = selected
        setProviderState(selected)
        if (selected) persistPreference(PROVIDER_STORAGE_KEY, selected)
        setFormatterAvailable(data.formatter.available)
        autoFormatRef.current = data.formatter.available && loadAutoFormat()
        setAutoFormatState(autoFormatRef.current)

        if (data.enabled && providers.length > 0) {
          maxUploadBytesRef.current = data.maxUploadBytes
          setCapability({ status: 'ready', maxUploadBytes: data.maxUploadBytes })
        } else {
          unavailable('Voice input is unavailable. Server not configured.')
        }
      })
      .catch(() => {
        if (cancelled) return
        unavailable('Could not reach voice service.')
      })
    return () => { cancelled = true }
  }, [statusCheck])

  // Cleanup on unmount
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      transcribingRef.current = null
      if (takeRef.current) endTake(takeRef.current)
      void sessionRef.current?.release().catch(() => {})
    }
  }, [endTake])

  const fetchWithTimeout = useCallback(async (
    input: RequestInfo | URL,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetch(input, { ...init, signal: controller.signal })
    } finally {
      clearTimeout(timeout)
    }
  }, [])

  // One whole-take blob → raw transcript. ok:false means a failure (network /
  // timeout / HTTP error) the caller can Retry from the cached blob; ok with
  // empty text means the recording held no speech.
  const postTranscribe = useCallback(async (
    blob: Blob, provider: VoiceProvider, isCurrent: () => boolean,
  ): Promise<TranscribeResult> => {
    const formData = new FormData()
    formData.append('audio', blob, filenameForMime(blob.type))
    formData.append('provider', provider)

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchWithTimeout(`${API}/voice/transcribe`, {
          method: 'POST',
          body: formData,
        }, TRANSCRIBE_TIMEOUT_MS)

        const waitMs = res.status === 429 && attempt === 0 ? parseRetryAfterMs(res.headers.get('retry-after')) : Infinity
        if (waitMs <= MAX_RATE_LIMIT_WAIT_MS) {
          await delay(waitMs)
          if (!isCurrent()) break // Canceled: do not send the audio again.
          continue
        }
        if (!res.ok) return await failureOf(res)
        const data = await res.json() as { text?: string }
        return { ok: true, text: data.text ?? '' }
      } catch {
        break
      }
    }
    return { ok: false, message: TRANSCRIBE_FAILED }
  }, [fetchWithTimeout])

  // Whole transcript → polished text. Never throws: on any failure it returns
  // the best available text (server raw fallback, or the input) with ok:false so
  // callers can both keep the words AND report that formatting didn't run.
  const requestFormat = useCallback(async (text: string, target: VoiceTargetContext): Promise<FormatResult> => {
    try {
      const res = await fetchWithTimeout(`${API}/voice/format`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, surface: target.surface === 'chat' ? 'terminal' : target.surface, filePath: target.filePath }),
      }, FORMAT_TIMEOUT_MS)
      if (!res.ok) return { text, ok: false }
      const data = await res.json() as { displayText?: string; formattingStatus?: string }
      const out = (data.displayText ?? '').trim()
      if (!out) return { text, ok: false }
      return { text: out, ok: data.formattingStatus === 'formatted' }
    } catch {
      return { text, ok: false }
    }
  }, [fetchWithTimeout])

  // transcribe → (no-speech | fail | format → append). Shared by stop() and
  // retry(); `transcribingRef` guards every async hop.
  const processTake = useCallback(async (
    blob: Blob,
    runId: number,
    target: VoiceTargetContext,
    provider: VoiceProvider,
    shouldAutoFormat: boolean,
    streamResult: Promise<string | null> | null = null,
  ) => {
    const isCurrent = () => transcribingRef.current === runId
    let streamedText: string | null = null
    if (streamResult) {
      try {
        streamedText = await streamResult
      } catch {
        streamedText = null
      }
      if (!isCurrent()) return
    }
    const result: TranscribeResult = streamedText?.trim()
      ? { ok: true, text: streamedText }
      : await postTranscribe(blob, provider, isCurrent)
    if (!isCurrent()) return

    if (!result.ok) {
      dispatch({ type: 'FAIL', message: result.message, runId, retryable: true })
      return
    }
    const text = result.text.trim()
    if (text === '') {
      audioRef.current = null
      dispatch({ type: 'NO_SPEECH', message: 'No speech detected.', runId })
      return
    }

    let output = text
    if (shouldAutoFormat) {
      const formatted = await requestFormat(text, target)
      if (!isCurrent()) return
      output = formatted.text
    }
    audioRef.current = null
    dispatch({ type: 'TRANSCRIBED', runId })
    if (target.surface === 'chat') onChatText(target.sessionName!, output)
    else setAppendText({ text: output, key: runId })
  }, [postTranscribe, requestFormat, onChatText])

  const setProvider = useCallback((nextProvider: VoiceProvider) => {
    if (preferencesLocked(selectInteractionState(phaseRef.current))) return
    if (!availableProviders.includes(nextProvider)) return
    providerRef.current = nextProvider
    setProviderState(nextProvider)
    persistPreference(PROVIDER_STORAGE_KEY, nextProvider)
  }, [availableProviders])

  const setAutoFormat = useCallback((enabled: boolean) => {
    if (preferencesLocked(selectInteractionState(phaseRef.current))) return
    if (enabled && !formatterAvailable) return
    autoFormatRef.current = enabled
    setAutoFormatState(enabled)
    persistPreference(AUTO_FORMAT_STORAGE_KEY, enabled ? '1' : '0')
  }, [formatterAvailable])

  /** A run from idle starts with nothing of an earlier one: no audio that Retry would
   *  send, no text that a new tray would take for its own. */
  const forgetLastRun = () => {
    audioRef.current = null
    setAppendText(null)
  }

  const open = useCallback((ctx: VoiceTargetContext) => {
    if (phaseRef.current.phase !== 'idle') return
    forgetLastRun()
    dispatch({ type: 'OPEN', target: ctx })
  }, [])

  const retarget = useCallback((ctx: VoiceTargetContext) => {
    dispatch({ type: 'RETARGET', target: ctx })
  }, [])

  const record = useCallback((ctx?: VoiceTargetContext) => {
    if (capability.status !== 'ready') return
    const phase = phaseRef.current
    const target = phase.phase === 'idle'
      ? ctx
      : (phase.phase === 'composing' || phase.phase === 'error') ? phase.target : undefined
    if (!target) return // a take is already in flight, or no target to record into

    const selectedProvider = providerRef.current
    if (!selectedProvider) return

    const runId = ++runCounterRef.current
    const stream = selectedProvider === 'codex' ? createCodexVoiceStream() : null
    const take: ActiveTake = { runId, provider: selectedProvider, stream, capture: new AbortController(), ended: false }
    takeRef.current = take
    const pcmSink: PcmCaptureSink | undefined = stream ? {
      start: stream.start,
      append: stream.append,
      fail: stream.close,
    } : undefined
    if (phase.phase === 'idle') forgetLastRun()
    setElapsedMs(0)
    dispatch({ type: 'START_RECORD', target, runId })

    startCaptureSession({
      onElapsed: setElapsedMs,
      // It can come before the session, so the effect below ends the take.
      onEnded: () => { take.ended = true; setEndedRun(runId) },
    }, pcmSink, take.capture.signal)
      .then(session => {
        setTimeout(() => {
          const p = phaseRef.current
          if (!mountedRef.current || p.phase !== 'requesting_permission' || p.runId !== runId) {
            endTake(take)
            void session.release().catch(() => {})
            return
          }
          sessionRef.current = session
          dispatch({ type: 'PERMISSION_GRANTED', startedAt: Date.now(), runId })
        }, 0)
      })
      .catch((error: unknown) => {
        endTake(take)
        const p = phaseRef.current
        if (!mountedRef.current || p.phase !== 'requesting_permission' || p.runId !== runId) return
        dispatch({ type: 'PERMISSION_DENIED', message: micFailure(error), runId })
      })
  }, [capability, endTake])

  const stop = useCallback(() => {
    const phase = phaseRef.current
    if (phase.phase !== 'recording') return
    const session = sessionRef.current
    const runId = phase.runId
    const target = phase.target
    const take = takeRef.current
    if (!take || take.runId !== runId) return
    const shouldAutoFormat = autoFormatRef.current

    transcribingRef.current = runId
    dispatch({ type: 'STOP', runId })
    void (async () => {
      let blob: Blob | null = null
      let streamResult: Promise<string | null> | null = null
      try {
        blob = session ? await session.stop() : null
        if (blob && blob.size > 0) streamResult = take.stream?.finish() ?? null
      } catch {
        blob = null
      } finally {
        await session?.release().catch(() => {})
        if (sessionRef.current === session) sessionRef.current = null
      }
      if (transcribingRef.current !== runId) return // Discarded or unmounted.

      if (!blob || blob.size === 0) {
        endTake(take)
        audioRef.current = null
        dispatch(take.ended
          ? { type: 'FAIL', message: 'Recording failed.', runId }
          : { type: 'NO_SPEECH', message: 'No speech detected.', runId })
        return
      }
      if (blob.size > maxUploadBytesRef.current) {
        endTake(take)
        audioRef.current = null
        dispatch({ type: 'FAIL', message: 'Recording too long. Keep it shorter.', runId })
        return
      }
      audioRef.current = blob
      await processTake(
        blob,
        runId,
        target,
        take.provider,
        shouldAutoFormat,
        streamResult,
      )
      // finish() already terminalized the client; only forget this take if it
      // was not discarded or replaced while the transcript was pending.
      if (takeRef.current === take) takeRef.current = null
    })()
  }, [endTake, processTake])
  useEffect(() => { stopRef.current = stop })

  const retry = useCallback(() => {
    const phase = phaseRef.current
    const target = phase.phase === 'error' ? phase.target : selectFailure(phase)?.target
    if (!target) return
    const blob = audioRef.current
    if (!blob) { record(target); return } // Nothing to send again, so take it again.
    const selectedProvider = providerRef.current
    if (!selectedProvider || !availableProviders.includes(selectedProvider)) return
    const runId = ++runCounterRef.current
    transcribingRef.current = runId
    dispatch({ type: 'RETRY', runId })
    void processTake(
      blob,
      runId,
      target,
      selectedProvider,
      autoFormatRef.current,
    )
  }, [availableProviders, processTake, record])

  // End the take at the session cap, or when its recording ended by itself, so that
  // the audio up to then is transcribed.
  useEffect(() => {
    if (voiceState.phase.phase !== 'recording') return
    if (elapsedMs >= MAX_RECORDING_SECONDS * 1000 || endedRun === voiceState.phase.runId) stopRef.current()
  }, [elapsedMs, endedRun, voiceState.phase])

  const confirm = useCallback((_text: string) => { dispatch({ type: 'CONFIRM' }) }, [])
  const copy = useCallback((text: string) => {
    // COPY can close the tray, and the draft goes with it.
    void writeTextToClipboard(text).then(copied => { if (copied) dispatch({ type: 'COPY' }) })
  }, [])
  const discard = useCallback(() => {
    if (takeRef.current) endTake(takeRef.current)
    const session = sessionRef.current
    if (session) { void session.release().catch(() => {}); sessionRef.current = null }
    audioRef.current = null
    transcribingRef.current = null
    dispatch({ type: 'DISCARD' })
  }, [endTake])
  const closeTray = useCallback(() => {
    const target = selectTarget(phaseRef.current)
    if (target && target.surface !== 'chat') discard()
  }, [discard])
  const markTargetLost = useCallback(() => { dispatch({ type: 'TARGET_LOST' }) }, [])

  // Format arbitrary draft text (the tray's Format button) using the run's
  // frozen target for surface/file context.
  const format = useCallback(async (text: string): Promise<FormatResult> => {
    const p = phaseRef.current
    const target = 'target' in p ? p.target : null
    if (!formatterAvailable || !target || !text.trim()) return { text, ok: false }
    return requestFormat(text, target)
  }, [formatterAvailable, requestFormat])

  const { phase } = voiceState
  return {
    capability,
    availableProviders,
    provider,
    setProvider,
    formatterAvailable,
    autoFormat,
    setAutoFormat,
    state: selectInteractionState(phase),
    elapsedMs,
    appendText: phase.phase === 'idle' ? null : appendText,
    target: selectTarget(phase),
    errorMessage: selectErrorMessage(phase),
    notice: selectNotice(phase),
    failure: selectFailure(phase),
    open, record, retarget, stop, retry, format, confirm, copy, discard, closeTray, markTargetLost,
  }
}
