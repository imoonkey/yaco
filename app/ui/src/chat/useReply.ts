// Sends the answer to one prompt of an agent, and holds what became of it.
import { useEffect, useState } from 'react'
import { answerPrompt } from '../hooks/useApi'
import { ApiError } from '../lib/apiError'
import type { ChatPrompt, PromptReply } from '../types'
import { updateChatSession } from './sessionStore'

/** A double tap on one card must not answer the next one. */
const ARM_MS = 600

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export interface ReplyTarget {
  handle: string
  id: string
  prompt: ChatPrompt
  onAnswered(id: string): void
  reload(): Promise<void>
}

export function useReply({ handle, id, prompt, onAnswered, reload }: ReplyTarget) {
  const [armed, setArmed] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Keys went out: whatever a later look says, it is finished in Terminal. */
  const [closed, setClosed] = useState<string | null>(null)
  const answerable = prompt.answerable && closed === null
  useEffect(() => {
    if (!answerable) return
    const timer = setTimeout(() => setArmed(true), ARM_MS)
    return () => {
      clearTimeout(timer)
      setArmed(false)
    }
  }, [answerable])

  const send = async (reply: PromptReply) => {
    setError(null)
    setSending(true)
    updateChatSession(handle, () => ({ unsureAnswer: null }))
    try {
      await answerPrompt(handle, id, reply)
      updateChatSession(handle, s => ({ choices: Object.fromEntries(Object.entries(s.choices).filter(([key]) => key !== id)) }))
      onAnswered(id)
    } catch (e) {
      const isClosed = e instanceof ApiError && Boolean(e.body.partial || e.body.unknown)
      const refused = e instanceof ApiError && e.status < 500 && !isClosed
      if (!refused) updateChatSession(handle, () => ({ unsureAnswer: id }))
      if (isClosed) setClosed(errorText(e))
      else {
        // A lost response can hide an answer that arrived. To send it again is safe.
        setError(`${refused ? 'Not sent' : 'Not confirmed'}: ${errorText(e)}`)
        await reload()
      }
    } finally {
      setSending(false)
    }
  }

  return {
    answerable, armed, sending, send,
    /** Why it is not answered. */
    problem: closed ?? prompt.reason ?? error,
    clearError: () => setError(null),
  }
}
