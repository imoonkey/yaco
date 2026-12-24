import codexPcmProcessorUrl from '../audio/codexPcmProcessor.ts?worker&url'

// Single-take audio capture as a plain module (not a hook). MediaRecorder owns
// the canonical whole-take Blob. A caller may additionally request parallel
// PCM16 frames; failure of that optional path never invalidates the Blob.

const ELAPSED_INTERVAL_MS = 1000
const PCM_DRAIN_TIMEOUT_MS = 1000
const RECORDER_STOP_GRACE_MS = 500

// Overall session cap. The module reports elapsed time; the consuming hook
// enforces the cap by calling stop() (the single path that finalizes a take).
export const MAX_RECORDING_SECONDS = 300

const AUDIO_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
}

// MediaRecorder container/codec preference: Opus-in-WebM is the smallest upload
// and Groq-accepted; Safari only records mp4/aac. Pick the first supported.
const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
]

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return ''
  for (const mime of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mime)) return mime
  }
  return ''
}

// Upload filename for a recorder mime. The server allow-list falls back to the
// extension when a Blob carries no usable MIME, so the suffix must be honest.
export function filenameForMime(mime: string): string {
  if (mime.includes('ogg')) return 'take.ogg'
  if (mime.includes('mp4')) return 'take.mp4'
  return 'take.webm'
}

// PCM is optional, so browser capability remains the MediaRecorder baseline.
export function checkBrowserCapability(): { ok: boolean; message?: string } {
  if (typeof window === 'undefined') {
    return { ok: false, message: 'No browser environment.' }
  }
  if (!window.isSecureContext) {
    return { ok: false, message: 'Secure context required (HTTPS or localhost).' }
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return { ok: false, message: 'Browser does not support audio capture.' }
  }
  if (typeof MediaRecorder === 'undefined') {
    return { ok: false, message: 'Browser does not support audio recording.' }
  }
  return { ok: true }
}

export interface CaptureSession {
  /** Stop recording and resolve the complete take after optional PCM drain.
   *  Idempotent: a second call resolves null. */
  stop: () => Promise<Blob | null>
  /** Stop every owned browser audio resource. Idempotent and safe after stop(). */
  release: () => Promise<void>
}

export interface CaptureCallbacks {
  onElapsed?: (ms: number) => void
  /** Called once when the recording ends without stop(): the microphone went away, or
   *  the recorder failed. stop() still gives the audio up to then. */
  onEnded?: () => void
  /** Reserved seam for a future silence auto-stop layer (an AnalyserNode RMS
   *  watcher would call the session's own stop()). Unused in v1. */
  onAutoStop?: (blob: Blob | null) => void
}

export interface PcmCaptureSink {
  start: (sampleRateHz: number) => void
  append: (chunk: Int16Array) => void
  /** Called once when PCM becomes unavailable; it may precede start(). The
   *  canonical Blob capture continues. */
  fail: () => void
}

// The session constructor, narrowed so tests can inject a fake recorder without
// a real mic. The real implementation below satisfies it.
export type CaptureLoader = (
  callbacks: CaptureCallbacks,
  pcmSink?: PcmCaptureSink,
  signal?: AbortSignal,
) => Promise<CaptureSession>

declare global {
  interface Window {
    __YACO_FAKE_CAPTURE__?: CaptureLoader
  }
}

/** Acquire the mic and start a whole-take recording plus optional PCM capture.
 *  `signal` turns the mic off at once, also while the capture still starts up and the
 *  caller has no session to release. */
export async function startCaptureSession(
  callbacks: CaptureCallbacks,
  pcmSink?: PcmCaptureSink,
  signal?: AbortSignal,
): Promise<CaptureSession> {
  const fakeEnabled = import.meta.env.DEV || import.meta.env.VITE_YACO_E2E_FAKE_CAPTURE === '1'
  const fake = fakeEnabled && typeof window !== 'undefined'
    ? window.__YACO_FAKE_CAPTURE__
    : undefined
  if (fake) return fake(callbacks, pcmSink, signal)

  const stream = await navigator.mediaDevices.getUserMedia(AUDIO_CONSTRAINTS)
  const stopTracks = (): void => stream.getTracks().forEach(track => track.stop())
  if (signal?.aborted) {
    stopTracks()
    throw new Error('Capture canceled.')
  }
  signal?.addEventListener('abort', stopTracks)
  const mimeType = pickMimeType()

  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
  } catch (error) {
    stopTracks()
    throw error
  }

  const chunks: Blob[] = []
  let stopped = false
  let released = false
  let elapsedTimer: ReturnType<typeof setInterval> | null = null
  let pcmCapture: PcmCapture | null = null

  const blobType = (): string => recorder.mimeType || mimeType || 'audio/webm'
  const assembled = (): Blob | null =>
    chunks.length ? new Blob(chunks, { type: blobType() }) : null

  const release = async (): Promise<void> => {
    if (released) return
    released = true
    if (elapsedTimer) clearInterval(elapsedTimer)
    try {
      if (recorder.state !== 'inactive') recorder.stop()
    } catch {
      // The recorder is already unusable; the remaining resources still close.
    } finally {
      stopTracks()
      await pcmCapture?.close()
    }
  }

  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  // The recorder sends its last audio, then `stop`, when the last track ends.
  let ended = false
  const end = (): void => {
    if (ended || stopped || released) return
    ended = true
    if (elapsedTimer) clearInterval(elapsedTimer)
    stopTracks()
    callbacks.onEnded?.()
  }
  recorder.onstop = end
  // Free the mic at once. `stop` normally follows an error with the audio up to then.
  recorder.onerror = () => {
    stopTracks()
    setTimeout(end, RECORDER_STOP_GRACE_MS)
  }

  if (pcmSink) {
    pcmCapture = await startPcmCapture(stream, pcmSink)
  }

  try {
    if (signal?.aborted) throw new Error('Capture canceled.')
    recorder.start()
  } catch (error) {
    await pcmCapture?.close()
    stopTracks()
    throw error
  }
  pcmCapture?.start()

  const startedAt = Date.now()
  elapsedTimer = setInterval(() => {
    callbacks.onElapsed?.(Date.now() - startedAt)
  }, ELAPSED_INTERVAL_MS)

  const stopRecorder = (): Promise<Blob | null> => {
    if (recorder.state === 'inactive') return Promise.resolve(assembled())
    // onstop fires after the final dataavailable, so the blob is complete.
    return new Promise<Blob | null>((resolve) => {
      recorder.onstop = () => resolve(assembled())
      try {
        recorder.stop()
      } catch {
        resolve(assembled())
      }
    })
  }

  const stop = async (): Promise<Blob | null> => {
    if (stopped || released) return null
    stopped = true
    if (elapsedTimer) clearInterval(elapsedTimer)
    const [blob] = await Promise.all([
      stopRecorder(),
      pcmCapture?.flush(),
    ])
    return blob
  }

  return { stop, release }
}

interface PcmCapture {
  start: () => void
  flush: () => Promise<void>
  close: () => Promise<void>
}

async function startPcmCapture(
  stream: MediaStream,
  sink: PcmCaptureSink,
): Promise<PcmCapture | null> {
  let sinkFailed = false
  const failSink = (): void => {
    if (sinkFailed) return
    sinkFailed = true
    try {
      sink.fail()
    } catch {
      // The fallback recorder must survive a broken optional sink.
    }
  }

  let context: AudioContext
  try {
    context = new AudioContext()
  } catch {
    failSink()
    return null
  }

  let source: MediaStreamAudioSourceNode | null = null
  let node: AudioWorkletNode | null = null
  let started = false
  let drained = false
  let closed = false
  let flushPromise: Promise<void> | null = null
  let resolveDrain: (() => void) | null = null
  let drainTimer: ReturnType<typeof setTimeout> | null = null

  const settleDrain = (): void => {
    if (drainTimer) clearTimeout(drainTimer)
    drainTimer = null
    resolveDrain?.()
    resolveDrain = null
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    if (!drained) failSink()
    settleDrain()
    try {
      node?.port.close()
      source?.disconnect()
      node?.disconnect()
    } catch {
      // A browser may already have disconnected a failed audio graph.
    }
    await context.close().catch(() => undefined)
  }

  try {
    await context.audioWorklet.addModule(codexPcmProcessorUrl)
    source = context.createMediaStreamSource(stream)
    node = new AudioWorkletNode(context, 'codex-pcm-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
    })
    node.port.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data
      if (
        typeof message === 'object'
        && message !== null
        && 'type' in message
        && message.type === 'frame'
        && 'pcm16' in message
        && message.pcm16 instanceof Int16Array
      ) {
        try {
          sink.append(message.pcm16)
        } catch {
          failSink()
          settleDrain()
          void close()
        }
        return
      }
      if (
        typeof message === 'object'
        && message !== null
        && 'type' in message
        && message.type === 'drained'
      ) {
        drained = true
        settleDrain()
        return
      }
      failSink()
      settleDrain()
      void close()
    }
    node.onprocessorerror = () => {
      failSink()
      settleDrain()
      void close()
    }
    await context.resume()
    sink.start(context.sampleRate)
  } catch {
    failSink()
    await close()
    return null
  }

  const start = (): void => {
    if (started || closed) return
    started = true
    try {
      source!.connect(node!)
      node!.connect(context.destination)
    } catch {
      failSink()
      void close()
    }
  }

  const flush = async (): Promise<void> => {
    if (closed) return
    if (!flushPromise) {
      flushPromise = new Promise<void>((resolve) => {
        resolveDrain = resolve
        drainTimer = setTimeout(() => {
          failSink()
          settleDrain()
        }, PCM_DRAIN_TIMEOUT_MS)
        try {
          node!.port.postMessage({ type: 'flush' })
        } catch {
          failSink()
          settleDrain()
        }
      }).then(close)
    }
    await flushPromise
  }

  return { start, flush, close }
}
