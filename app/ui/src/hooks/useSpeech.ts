import { useState, useEffect, useRef, useCallback } from 'react'
import { toast } from 'sonner'
import { API } from './useApi'

const SUPPORTED = typeof window !== 'undefined' && typeof Audio !== 'undefined'

const STORAGE_KEY = 'yaco.voiceReadback'

const FALLBACK_TOLD_KEY = 'yaco.voiceFallbackTold'

const CJK = /[\u3400-\u9FFF\uF900-\uFAFF]/

// 50 ms of silence. iOS plays later audio only on an element that a gesture has started.
const SILENT_MP3 =
  'data:audio/mpeg;base64,SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYyLjMuMTAwAAAAAAAAAAAAAAD/84TAAAAAAAAAAAAASW5mbwAAAA8AAAAFAAABOACxsbGxsbGxsbGxsbGxsbGxsbGxxMTExMTExMTExMTExMTExMTExMTY2NjY2NjY2NjY2NjY2NjY2NjY2Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs//////////////////////////8AAAAATGF2YzYyLjExAAAAAAAAAAAAAAAAJARQAAAAAAAAAThc2UIYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/8xTEAAAAA0gAAAAATEFNRTMuMTAxICj/8xTECwAAA0gAAAAAYmV0YSAzKVVVVVX/8xTEFgAAA0gAAAAAVVVVVVVVVVVVVVX/8xTEIQAAA0gAAAAAVVVVVVVVVVVVVVX/8xTELAAAA0gAAAAAVVVVVVVVVVVVVVU='

function loadEnabled(): boolean {
  try { return localStorage.getItem(STORAGE_KEY) === '1' } catch { return false }
}

function browserTtsAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  )
}

function detectLang(text: string): string {
  return CJK.test(text) ? 'zh-CN' : 'en-US'
}

function isAbortError(err: unknown): boolean {
  // By name: a rejected fetch and a rejected play() can have different error classes.
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError'
}

/** One time for each browser, until the service works again. */
function tellFallback(): void {
  try {
    if (localStorage.getItem(FALLBACK_TOLD_KEY)) return
    localStorage.setItem(FALLBACK_TOLD_KEY, '1')
  } catch { return }
  toast(browserTtsAvailable()
    ? 'The natural voice is not available now. The voice of your browser reads instead.'
    : 'Read aloud is not available now.')
}

function forgetFallback(): void {
  try { localStorage.removeItem(FALLBACK_TOLD_KEY) } catch { /* ignore */ }
}

/** True in one window of this browser. The lock stays until the page closes, so a slow window does
 * not read the notice again. */
function claimNotice(key: string): Promise<boolean> {
  if (!navigator.locks) return Promise.resolve(true) // Only in a secure context.
  return new Promise(resolve => {
    navigator.locks.request(`yaco.speak:${key}`, { ifAvailable: true }, lock => {
      resolve(lock !== null)
      return lock ? new Promise<void>(() => {}) : undefined
    }).catch(() => resolve(true))
  })
}

/** A window without a gesture can be mute, so it lets the others claim first. */
const UNPRIMED_WAIT_MS = 500

export interface UseSpeech {
  supported: boolean
  enabled: boolean
  setEnabled: (on: boolean) => void
  /** `key` names the notice in all windows. */
  speak: (text: string, key: string) => void
}

export type VoiceReadback = Pick<UseSpeech, 'supported' | 'enabled' | 'setEnabled'>

/** An action after an await must check `speakIdRef`: a stale request must not speak over a newer
 * one. -> See: doc/main/app/ui/notifications.md */
export function useSpeech(): UseSpeech {
  const [enabled, setEnabledState] = useState<boolean>(() => SUPPORTED && loadEnabled())
  // A notification can arrive in the render that turns this off, before an effect runs.
  const enabledRef = useRef(enabled)
  const primedRef = useRef(false)
  const speakIdRef = useRef(0)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const urlRef = useRef<string | null>(null)

  const ensureAudio = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) audioRef.current = new Audio()
    return audioRef.current
  }, [])

  const revokeUrl = useCallback(() => {
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
  }, [])

  const preempt = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    audioRef.current?.pause()
    if (browserTtsAvailable()) window.speechSynthesis.cancel()
    revokeUrl()
  }, [revokeUrl])

  const speakViaBrowser = useCallback((text: string) => {
    if (!browserTtsAvailable() || !enabledRef.current) return
    try {
      window.speechSynthesis.cancel()
      const u = new SpeechSynthesisUtterance(text)
      u.lang = detectLang(text)
      window.speechSynthesis.speak(u)
    } catch { /* ignore */ }
  }, [])

  const prime = useCallback(() => {
    if (!SUPPORTED || primedRef.current) return
    // The call of play() in the gesture is the unlock, not its result.
    primedRef.current = true
    try {
      const audio = ensureAudio()
      audio.src = SILENT_MP3
      // No pause at the end of the clip: a speak() can use the element already.
      audio.play()?.catch(() => { /* autoplay policy; fallback tier still works */ })
    } catch { /* ignore */ }
    if (browserTtsAvailable()) {
      try {
        const u = new SpeechSynthesisUtterance(' ')
        u.volume = 0
        window.speechSynthesis.cancel()
        window.speechSynthesis.speak(u)
      } catch { /* ignore */ }
    }
  }, [ensureAudio])

  const speak = useCallback((text: string, key: string) => {
    if (!SUPPORTED || !enabledRef.current || !text) return
    const id = ++speakIdRef.current
    preempt()

    const current = () => id === speakIdRef.current && enabledRef.current

    void (async () => {
      if (!primedRef.current) await new Promise(resolve => setTimeout(resolve, UNPRIMED_WAIT_MS))
      if (!current() || !await claimNotice(key) || !current()) return

      const controller = new AbortController()
      abortRef.current = controller
      let res: Response
      try {
        res = await fetch(`${API}/voice/speak`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
          signal: controller.signal,
        })
      } catch (err) {
        if (isAbortError(err) || !current()) return
        speakViaBrowser(text)
        return
      }
      if (!current()) return
      if (res.status === 204) return
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { spoken?: string } | null
        if (!current()) return
        if (res.status === 502) tellFallback()
        speakViaBrowser(body?.spoken || text)
        return
      }
      forgetFallback()

      let blob: Blob
      try {
        blob = await res.blob()
      } catch (err) {
        if (isAbortError(err) || !current()) return
        speakViaBrowser(text)
        return
      }
      if (!current()) return

      const audio = ensureAudio()
      revokeUrl()
      const url = URL.createObjectURL(blob)
      urlRef.current = url
      audio.src = url
      try {
        await audio.play()
      } catch (err) {
        if (isAbortError(err) || !current()) return
        speakViaBrowser(text) // no gesture yet, or autoplay is blocked
      }
    })()
  }, [preempt, speakViaBrowser, ensureAudio, revokeUrl])

  const apply = useCallback((on: boolean) => {
    enabledRef.current = on // At once, for speak().
    setEnabledState(on)
    if (on) return
    // Else a speak in flight goes on when the user turns this on again.
    speakIdRef.current++
    preempt()
  }, [preempt])

  const setEnabled = useCallback((on: boolean) => {
    if (!SUPPORTED) return
    try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0') } catch { /* ignore */ }
    apply(on)
    if (on) prime()
  }, [apply, prime])

  useEffect(() => {
    if (!SUPPORTED) return
    const onStorage = (e: StorageEvent) => { if (e.key === STORAGE_KEY) apply(e.newValue === '1') }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [apply])

  useEffect(() => {
    if (!SUPPORTED || !enabled || primedRef.current) return
    // Not `pointerdown`: that of a finger does not allow sound.
    const onGesture = () => prime()
    window.addEventListener('click', onGesture, { capture: true, once: true })
    return () => window.removeEventListener('click', onGesture, true)
  }, [enabled, prime])

  // Do not clear enabledRef here: StrictMode runs this cleanup once at mount, and speak() would
  // then do nothing while the toggle is on.
  useEffect(() => () => {
    speakIdRef.current++
    preempt()
  }, [preempt])

  return { supported: SUPPORTED, enabled, setEnabled, speak }
}
