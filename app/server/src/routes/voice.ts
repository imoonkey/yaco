import { Hono } from 'hono'
import Groq from 'groq-sdk'
import { toFile } from 'groq-sdk/uploads'
import {
  CodexTranscribeError,
  inspectCodexTranscribe,
  transcribeCodex,
} from 'yaco-codex-transcribe'
import {
  VOICE_MAX_UPLOAD_BYTES,
  VOICE_MAX_TRANSCRIPT_CHARS,
  VOICE_MAX_SPEAK_CHARS,
} from '../lib/constants'
import { promptFilePath } from '../lib/prompt-path'
import { fail } from '../lib/response'
import { buildWhisperPrompt, buildFormatterPrompt } from '../lib/voice-prompts'
import { resolveFormatterModels, formatWithFallback, rewriteForSpeech } from '../lib/voice-formatter'
import { synthesizeSpeech, resolveTtsVoice } from '../lib/tts'

const DEFAULT_STT_MODEL = 'whisper-large-v3-turbo'

type VoiceSttProvider = 'codex' | 'groq'

const ALLOWED_AUDIO_MIME = new Set([
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/flac',
  'audio/x-flac',
])
const ALLOWED_AUDIO_EXT = new Set([
  'wav', 'webm', 'ogg', 'mpeg', 'mpga', 'mp3', 'mp4', 'm4a', 'flac',
])

/** A browser can send a blob without a type as application/octet-stream: then the extension
 * counts. */
function isAllowedAudio(audio: File): boolean {
  const mime = audio.type.split(';')[0].trim().toLowerCase()
  if (mime && mime !== 'application/octet-stream') {
    return ALLOWED_AUDIO_MIME.has(mime)
  }
  const ext = audio.name.split('.').pop()?.toLowerCase()
  return !!ext && ALLOWED_AUDIO_EXT.has(ext)
}

function getGroqClient(): Groq | null {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) return null
  return new Groq({ apiKey })
}

function getSttModel(): string {
  return process.env.GROQ_TRANSCRIPTION_MODEL || DEFAULT_STT_MODEL
}

function isVoiceSttProvider(value: FormDataEntryValue | null): value is VoiceSttProvider {
  return value === 'codex' || value === 'groq'
}

function mapUpstreamError(err: unknown): {
  status: 429 | 502
  error: string
  retryAfter?: string
} {
  if (err instanceof Groq.APIError && err.status === 429) {
    const retryAfter = err.headers?.get('retry-after') ?? undefined
    return { status: 429, error: 'Rate limit reached. Try again shortly.', retryAfter }
  }
  return { status: 502, error: 'Transcription failed. Try again.' }
}

function mapCodexError(err: CodexTranscribeError): {
  status: 429 | 502 | 503
  error: string
  retryAfter?: string
} {
  const code = err.code
  switch (code) {
    case 'not_configured':
      return { status: 503, error: 'Codex transcription is unavailable. Sign in with Codex.' }
    case 'expired_auth':
      return { status: 503, error: 'Codex login has expired. Sign in again.' }
    case 'rate_limited':
      return {
        status: 429,
        error: 'Rate limit reached. Try again shortly.',
        retryAfter: err.retryAfter,
      }
    case 'forbidden':
    case 'upstream':
    case 'network':
      return { status: 502, error: 'Transcription failed. Try again.' }
    default: {
      const unreachable: never = code
      return unreachable
    }
  }
}

const app = new Hono()

app.get('/status', async (c) => {
  const codex = await inspectCodexTranscribe()
  const tts = { enabled: true, voice: resolveTtsVoice() }
  const groqAvailable = Boolean(process.env.GROQ_API_KEY)
  const groq = groqAvailable
    ? { available: true as const, model: getSttModel() }
    : { available: false as const, reason: 'missing_api_key' as const }
  const formatter = groqAvailable
    ? { available: true as const, models: resolveFormatterModels() }
    : { available: false as const, reason: 'missing_api_key' as const }

  return c.json({
    // The speech output needs no key, so it must not enable the mic.
    enabled: codex.available || groq.available,
    providers: { codex, groq },
    formatter,
    maxUploadBytes: VOICE_MAX_UPLOAD_BYTES,
    tts,
  })
})

app.post('/transcribe', async (c) => {
  let formData: FormData
  try {
    formData = await c.req.formData()
  } catch {
    return fail(c, 400, 'Invalid voice recording.')
  }

  const audio = formData.get('audio')
  const language = formData.get('language')
  const context = formData.get('context')
  const provider = formData.get('provider')

  if (!audio || !(audio instanceof File)) {
    return fail(c, 400, 'Invalid voice recording.')
  }
  if (!isAllowedAudio(audio)) {
    return fail(c, 400, 'Unsupported audio format.')
  }
  if (audio.size > VOICE_MAX_UPLOAD_BYTES) {
    return fail(c, 413, 'Recording too large. Keep it short.')
  }
  if (language !== null && typeof language !== 'string') {
    return fail(c, 400, 'Invalid voice recording.')
  }
  if (context !== null && typeof context !== 'string') {
    return fail(c, 400, 'Invalid voice recording.')
  }
  if (!isVoiceSttProvider(provider)) {
    return fail(c, 400, 'Invalid transcription provider.')
  }

  const audioBytes = new Uint8Array(await audio.arrayBuffer())
  if (provider === 'codex') {
    try {
      const text = await transcribeCodex({
        audio: audioBytes,
        filename: audio.name || 'audio.wav',
        mimeType: audio.type || 'audio/wav',
        ...(language ? { language } : {}),
        signal: c.req.raw.signal,
      })
      return c.json({ text })
    } catch (err) {
      if (!(err instanceof CodexTranscribeError)) throw err
      const mapped = mapCodexError(err)
      if (mapped.retryAfter) c.header('retry-after', mapped.retryAfter)
      return fail(c, mapped.status, mapped.error)
    }
  }

  const groq = getGroqClient()
  if (!groq) {
    return fail(c, 503, 'Voice input is unavailable. Set GROQ_API_KEY.')
  }
  try {
    const file = await toFile(
      audioBytes,
      audio.name || 'audio.wav',
      { type: audio.type || 'audio/wav' },
    )
    const transcription = await groq.audio.transcriptions.create({
      model: getSttModel(),
      file,
      prompt: buildWhisperPrompt(context ?? undefined),
      ...(language ? { language } : {}),
    })
    return c.json({ text: transcription.text ?? '' })
  } catch (err) {
    const mapped = mapUpstreamError(err)
    if (mapped.retryAfter) c.header('retry-after', mapped.retryAfter)
    return fail(c, mapped.status, mapped.error)
  }
})

app.post('/format', async (c) => {
  const groq = getGroqClient()
  if (!groq) {
    return fail(c, 503, 'Voice input is unavailable. Set GROQ_API_KEY.')
  }

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'Invalid request.')
  }

  const { text, surface, filePath } = (body ?? {}) as {
    text?: unknown
    surface?: unknown
    filePath?: unknown
  }

  if (typeof text !== 'string') {
    return fail(c, 400, 'Invalid request.')
  }
  if (typeof surface !== 'string' || !['editor', 'terminal'].includes(surface)) {
    return fail(c, 400, 'Invalid request.')
  }
  const safeFilePath = promptFilePath(filePath, /^[A-Za-z0-9._@+/-]+$/)
  if (safeFilePath === null) {
    return fail(c, 400, 'Invalid request.')
  }

  if (text.length > VOICE_MAX_TRANSCRIPT_CHARS) {
    return fail(c, 413, 'Transcript too long.')
  }
  if (text.trim() === '') {
    return c.json({ displayText: '', formattingStatus: 'empty' })
  }

  const systemPrompt = buildFormatterPrompt(surface, safeFilePath)
  const models = resolveFormatterModels()
  const result = await formatWithFallback(models, systemPrompt, text)

  const response: Record<string, string> = {
    displayText: result.text,
    formattingStatus: result.status,
  }
  if (result.warning) response.warning = result.warning
  return c.json(response)
})

// Without GROQ_API_KEY it speaks the raw text. For each other status than 200, the page speaks with
// the voice of the browser.
app.post('/speak', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'Invalid request.')
  }

  const { text } = (body ?? {}) as { text?: unknown }
  if (typeof text !== 'string') {
    return fail(c, 400, 'Invalid request.')
  }
  // By code points, like NOTICE_MAX: the UTF-16 length of the same text can be larger.
  if ([...text].length > VOICE_MAX_SPEAK_CHARS) {
    return fail(c, 413, 'Text too long.')
  }
  if (text.trim() === '') {
    return c.body(null, 204)
  }

  // rewriteForSpeech gives the raw text on a failure, but the model can also return nothing.
  const rewritten = process.env.GROQ_API_KEY ? await rewriteForSpeech(text) : text
  const spoken = [...rewritten.trim()].slice(0, VOICE_MAX_SPEAK_CHARS).join('') || text

  let audio: Buffer<ArrayBuffer>
  try {
    audio = await synthesizeSpeech(spoken, resolveTtsVoice())
  } catch (err) {
    // An unofficial endpoint: the log has the reason, and the page uses its own voice.
    console.warn(`[voice-speak] synthesis failed: ${err instanceof Error ? err.message : String(err)}`)
    return fail(c, 502, 'Speech synthesis failed.')
  }

  return new Response(audio, {
    headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' },
  })
})

export const voiceRoutes = app
