import type { MsEdgeTTS } from 'msedge-tts'
import type { Readable } from 'node:stream'

/** It also reads English words. The zh-CN-*MultilingualNeural voices give empty audio at this
 * endpoint. */
const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural'

/** Also for the connect, which is the most likely to hang: the endpoint is unofficial. */
const SYNTH_TIMEOUT_MS = 15000

export function resolveTtsVoice(): string {
  return process.env.VOICE_TTS_VOICE?.trim() || DEFAULT_VOICE
}

/** The text goes into an SSML document. `&` first, or it escapes the other entities again. */
export function escapeForSsml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/** close() can throw before the socket is open, and must not hide the first error. */
function safeClose(tts: MsEdgeTTS): void {
  try { tts.close() } catch { /* socket may not be open */ }
}

/** One timer and one cleanup for all ends, so that a connect that hangs leaves no socket. */
export async function synthesizeSpeech(text: string, voice: string): Promise<Buffer<ArrayBuffer>> {
  // Optional, so it can be absent: its `preinstall: npx only-allow pnpm` fails under npm. A static
  // import would stop the server; here the page speaks with the voice of the browser.
  const { MsEdgeTTS: MsEdgeTtsClient, OUTPUT_FORMAT } = await import('msedge-tts')
  const tts = new MsEdgeTtsClient()

  return await new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
    const chunks: Buffer[] = []
    let settled = false
    let audioStream: Readable | undefined

    const timer = setTimeout(() => {
      fail(new Error('edge-tts synthesis timed out'))
    }, SYNTH_TIMEOUT_MS)

    function cleanup(): void {
      clearTimeout(timer)
      audioStream?.destroy()
      safeClose(tts)
    }
    function fail(err: Error): void {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    }
    function succeed(buffer: Buffer<ArrayBuffer>): void {
      if (settled) return
      settled = true
      cleanup()
      resolve(buffer)
    }

    // The timer can end it during the connect: look at `settled` after setMetadata.
    void (async () => {
      try {
        await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
        if (settled) return
        audioStream = tts.toStream(escapeForSsml(text)).audioStream
        audioStream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        audioStream.on('error', fail)
        audioStream.on('end', () => {
          const buffer = Buffer.concat(chunks)
          if (buffer.length === 0) {
            fail(new Error('edge-tts returned no audio'))
            return
          }
          succeed(buffer)
        })
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)))
      }
    })()
  })
}
