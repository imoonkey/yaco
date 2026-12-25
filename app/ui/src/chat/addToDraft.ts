import { setDraftAt } from './dictation'
import { getChatSession } from './sessionStore'

/** Above the start of an answer at the end of the draft: below it, the comment would be the answer. */
export function draftWith(draft: string, comment: string): string {
  const open = /(?:^|\n)(> .*\nMy answer:\s*)$/.exec(draft)?.[1] ?? ''
  return [draft.slice(0, draft.length - open.length).trimEnd(), comment, open].filter(Boolean).join('\n\n')
}

export function addToDraft(handle: string, comment: string): void {
  const draft = draftWith(getChatSession(handle).draft, comment)
  setDraftAt(handle, draft, draft.lastIndexOf(comment) + comment.length)
}
