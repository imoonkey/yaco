import { setDraftAt } from './dictation'
import { getChatSession, joinDraft } from './sessionStore'

const OPEN_ANSWER = /(?:^|\n)(> .*\nMy answer:\s*)$/

/** Above the start of an answer at the end of the draft: below it, the comment would be the answer. */
export function draftWith(draft: string, comment: string): string {
  const open = OPEN_ANSWER.exec(draft)?.[1] ?? ''
  return [draft.slice(0, draft.length - open.length).trimEnd(), comment, open].filter(Boolean).join('\n\n')
}

/** A refused text goes above what the draft has got since then. */
export const giveBack = (refused: string, draft: string): string =>
  (draft && OPEN_ANSWER.test(refused) ? draftWith(refused, draft) : joinDraft(refused, draft))

export function addToDraft(handle: string, comment: string): void {
  const draft = draftWith(getChatSession(handle).draft, comment)
  setDraftAt(handle, draft, draft.lastIndexOf(comment) + comment.length)
}
