// The reply that the agent writes now, before its log has it. The hook that tells the text
// does not name the log record, so the two are paired by time and text.
// -> See: doc/main/app/ui/chat-view.md#live-text
import type { LiveText, LiveTurn } from './live'
import { liveItems, type ChatPage } from './transcript'

/** The clock of the hook has seconds, and a record can have its time before the first line. */
const SLACK_MS = 3000

/** The text to draw below `page`, or null; without the space at its ends, as in the log. It is one test on what is on screen, with no
 *  memory: a reply that starts with the words of an earlier one is hidden only until it
 *  differs, and those words are on screen then. */
export function previewOf(turn: LiveTurn | null, page: ChatPage | null): LiveText | null {
  if (!turn?.text || !page) return null
  const { text: live, startedAt } = turn
  const text = live.text.trim()
  if (!text) return null
  const begun = Date.parse(live.startedAt) - SLACK_MS
  const oldest = page.items.find(item => item.ts !== null)?.ts
  // Its record can be on an older page.
  if (page.start > 0 && !(oldest && Date.parse(oldest) <= begun)) return null
  // A turn that no prompt opened begins with its first tool, after its first text.
  const from = Math.min(begun, Date.parse(startedAt) - SLACK_MS)
  // What came of a prompt that was taken back is not on the screen.
  const logged = liveItems(page.items).some((item) => {
    if (item.kind !== 'assistant' || !item.ts || Date.parse(item.ts) < from) return false
    const record = item.text.trim()
    return live.final ? record === text : record.startsWith(text)
  })
  return logged ? null : { ...live, text }
}
