import type { Agent, ChatRequest, ChatResponse } from 'weixin-agent-sdk'
import { withKeyedLock } from '../keyed-lock'
import { authorize } from './auth'
import { wechatRouter } from './router'

async function handle(request: ChatRequest): Promise<ChatResponse> {
  const { conversationId, text, media } = request

  // The SDK would send the text of an error to the sender, who can be a stranger.
  const access = await authorize(conversationId).catch((e: Error) => {
    console.error(`[wechat] ${e.message}`)
    return 'deny'
  })
  if (access === 'deny') return {}

  if (media) return { text: 'media messages not supported' }

  const chunks: string[] = []
  await wechatRouter.handleMessage({ conversationId }, text ?? '', async (reply) => {
    chunks.push(reply.kind === 'text' ? reply.text : `[attachment: ${reply.filename}]`)
  })
  return { text: chunks.join('\n\n') }
}

/** The SDK calls chat() concurrently; one conversation is answered in order. */
export const wechatAgent: Agent = {
  async chat(request: ChatRequest): Promise<ChatResponse> {
    return withKeyedLock(`wechat ${request.conversationId}`, () => handle(request))
  },
}
