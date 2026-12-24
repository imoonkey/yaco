// Which prompt of the user the visible text belongs to, and where a jump to one ends.
// Pure: positions in pixels from the top of the visible area.
// -> See: doc/main/app/ui/chat-view.md#prompt-bar
import { withoutImages, type ChatItem } from './transcript'

/** Where a jump puts the top of a prompt. */
const LINE = 8
/** Rows start at parts of a pixel. */
const SLACK = 1

export interface PromptPlace { key: string; top: number }
export type Prompt = ChatItem & { kind: 'user' }

/** Not `isPrompt`: that is also a message of an agent. */
export const isUserPrompt = (item: ChatItem): item is Prompt => item.kind === 'user'

export const promptLabel = ({ text }: Prompt): string => (withoutImages(text) || text).replace(/\s+/g, ' ').slice(0, 200)

/** The prompt that the text at the top belongs to, and those around it. `landed` is where the
 *  last jump went, while nobody has scrolled since: a prompt near the end cannot reach the
 *  top, and a tall one starts above it. */
export function around(places: PromptPlace[], landed: string | null): { previous?: string; current?: string; next?: string } {
  const at = places.findIndex(({ key }) => key === landed)
  if (at !== -1) return { previous: places[at - 1]?.key, current: landed!, next: places[at + 1]?.key }
  return {
    previous: places.findLast(({ top }) => top < LINE - SLACK)?.key,
    current: places.findLast(({ top }) => top <= LINE + SLACK)?.key,
    next: places.find(({ top }) => top > LINE + SLACK)?.key,
  }
}

/** How far to scroll down so that the prompt is at the top, or, when it is that tall, so
 *  that its answer starts at the middle. */
export function landingShift(promptTop: number, answerTop: number | null, height: number): number {
  return Math.max(promptTop - LINE, answerTop === null ? -Infinity : answerTop - height / 2)
}
