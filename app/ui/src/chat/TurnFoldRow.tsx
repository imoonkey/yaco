import { formatDuration } from './duration'
import { Disclosure, type Disclosures } from './ToolGroup'
import type { TurnFold } from './turnFold'

const count = (n: number, noun: string) => n > 0 && `${n} ${noun}${n === 1 ? '' : 's'}`

/** The rows of the turn come below it in the list, not inside it. */
export function TurnFoldRow({ fold: { key, steps, messages, durationMs }, disclosures }: { fold: TurnFold; disclosures: Disclosures }) {
  const facts = [durationMs !== undefined && `Worked for ${formatDuration(durationMs)}`, count(steps, 'step'), count(messages, 'message')].filter(Boolean)
  return (
    <Disclosure testId="chat-turn-fold" ids={[key]} disclosures={disclosures} label={<span className="truncate">{facts.join(' · ') || 'Thought'}</span>} />
  )
}
