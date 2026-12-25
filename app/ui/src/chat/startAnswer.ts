import { setDraftAt } from './dictation'
import { getChatSession } from './sessionStore'

/** False: the composer holds something else, and that stays as it is. */
export function startAnswer(handle: string, start: string): boolean {
  const { draft, images, uploading } = getChatSession(handle)
  if (draft.includes(start.trimEnd())) return true
  if (draft.trim() !== '' || images.length + uploading > 0) return false
  setDraftAt(handle, start, start.length)
  return true
}
