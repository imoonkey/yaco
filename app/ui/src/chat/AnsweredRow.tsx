import { MarkdownText } from './MarkdownText'
import { Disclosure, type Disclosures } from './ToolGroup'
import type { AnsweredQuestion } from './transcript'

/** The answer is what the user looks for, so a long question gives way to it. */
export function AnsweredRow({ id, question: { title, answer, options }, disclosures, render }: {
  id: string; question: AnsweredQuestion; disclosures: Disclosures; render: (text: string) => string
}) {
  // Open, the row has all of both, and only the options come below it.
  const label = disclosures.open.has(id) ? <span className="min-w-0 whitespace-pre-wrap" style={{ color: 'var(--sol-text)' }}>{title} → {answer}</span> : (
    <span className="min-w-0 flex gap-1.5 whitespace-nowrap">
      <span className="min-w-0 truncate" style={{ color: 'var(--sol-text-faint)' }}>{title}</span>
      <span className="truncate max-w-[70%] shrink-0" style={{ color: 'var(--sol-text)' }}>→ {answer}</span>
    </span>
  )
  return (
    <Disclosure testId="chat-answered" ids={[id]} disclosures={disclosures} label={label}>
      <MarkdownText text={options} render={render} />
    </Disclosure>
  )
}
