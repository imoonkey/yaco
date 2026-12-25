import { useCallback } from 'react'
import { flushSync } from 'react-dom'
import { shownAgentView } from '../chat/agentView'
import { startAnswer } from '../chat/startAnswer'
import { errorText } from '../lib/apiError'
import { catchTyping, isTypingEarly } from '../lib/earlyTyping'
import { offerCopy } from '../lib/offerCopy'
import { SESSION_LIMIT_MS, write } from '../lib/write'
import type { AttentionItem } from './useAttention'

/** Opens the session of a question with the start of an answer in its input. */
export function useWriteAnswer(isMobile: boolean, openSession: (project: string, session: string) => void, closeBell: () => void) {
  return useCallback(async ({ subject, ask, generation }: AttentionItem) => {
    if (subject.kind !== 'session' || !ask) return
    const { project, sessionName } = subject
    flushSync(closeBell) // It gives the focus back to its button as it goes.
    const typing = catchTyping({ withKeyboard: true })
    openSession(project, sessionName)
    try {
      if (shownAgentView(isMobile) === 'terminal') await write('POST', '/api/attention/draft', { generation }, SESSION_LIMIT_MS)
      else if (!startAnswer(sessionName, ask.reply)) throw new Error('the input has another draft')
      typing.giveTo(sessionName, { afterDraft: true })
    } catch (e) {
      // The words were for this answer, and the focus is for the session.
      const focus = isTypingEarly() ? catchTyping({ withKeyboard: true }) : null
      typing.giveBack()
      focus?.giveTo(sessionName)
      offerCopy(`Your answer was not started: ${errorText(e)}`, ask.reply, generation)
    }
  }, [isMobile, openSession, closeBell])
}
