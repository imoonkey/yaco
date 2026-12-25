import { withoutImages, type ChatItem } from './transcript'

export const LINE = 8
/** Rows start at parts of a pixel. */
const SLACK = 1

export interface PromptPlace { key: string; top: number }
export type Prompt = ChatItem & { kind: 'user' }

/** Not `isPrompt`: that is also a message of an agent. */
export const isUserPrompt = (item: ChatItem): item is Prompt => item.kind === 'user'

export const promptLabel = ({ text }: Prompt): string => (withoutImages(text) || text).replace(/\s+/g, ' ').slice(0, 200)

/** `landed` is where the last jump went, while nobody has scrolled since: a prompt near the end
 * cannot reach the top, and a tall one starts above it. */
export function around(places: PromptPlace[], landed: string | null): { previous?: string; current?: string; next?: string } {
  const at = places.findIndex(({ key }) => key === landed)
  if (at !== -1) return { previous: places[at - 1]?.key, current: landed!, next: places[at + 1]?.key }
  return {
    previous: places.findLast(({ top }) => top < LINE - SLACK)?.key,
    current: places.findLast(({ top }) => top <= LINE + SLACK)?.key,
    next: places.find(({ top }) => top > LINE + SLACK)?.key,
  }
}

/** Where the way up goes next: the start of the last answer is a stop too, because a long one leaves
 * the user at its end. Not when the stop at its prompt shows that start too (`landingShift`). */
export function stopAbove(places: PromptPlace[], answer: PromptPlace | null, landed: string | null, height: number): string | undefined {
  const { previous } = around(places, landed)
  if (!answer || answer.top >= LINE - SLACK || places.some(({ key }) => key === landed)) return previous
  const promptTop = places.find(({ key }) => key === previous)?.top ?? -Infinity
  return answer.top - promptTop > height / 2 ? answer.key : previous
}

/** The prompt is at the top, or, when it is that tall, its answer starts at the middle. */
export function landingShift(promptTop: number, answerTop: number | null, height: number): number {
  return Math.max(promptTop - LINE, answerTop === null ? -Infinity : answerTop - height / 2)
}
