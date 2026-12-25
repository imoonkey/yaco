import { useId } from 'react'
import type { PromptQuestion } from '../types'
import { showHidden } from './showHidden'
import type { PromptChoice } from './sessionStore'

/** The limit of `yaco agent answer`. */
export const MAX_ANSWER = 500

interface QuestionFieldsProps {
  question: PromptQuestion
  withHeader: boolean
  choice: PromptChoice
  disabled: boolean
  onChoose(choice: PromptChoice): void
}

export function QuestionFields({ question: { header, question, options, multiSelect }, withHeader, choice, disabled, onChoose }: QuestionFieldsProps) {
  const name = useId()
  const type = multiSelect ? 'checkbox' : 'radio'
  const toggle = (index: number) => {
    if (!multiSelect) return onChoose({ ...choice, options: [index], other: false })
    const { options: held } = choice
    onChoose({ ...choice, options: held.includes(index) ? held.filter(i => i !== index) : [...held, index] })
  }
  const setOther = (other: boolean, text = choice.text) =>
    onChoose({ options: multiSelect || !other ? choice.options : [], other, text })
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="chat-question-text text-ui-lg font-semibold" style={{ color: 'var(--sol-text-dark)' }}>
        {withHeader && header && <span className="block text-ui-md font-medium" style={{ color: 'var(--sol-text)' }}>{showHidden(header)}</span>}
        {showHidden(question)}
      </legend>
      {options.map(({ label, description }, i) => (
        <label key={i} className="chat-question-row flex items-start gap-2.5">
          <input type={type} name={name} checked={choice.options.includes(i)} onChange={() => toggle(i)} />
          <span className="min-w-0">
            <span className="chat-question-text block text-ui-lg" style={{ color: 'var(--sol-text-dark)' }}>{showHidden(label)}</span>
            {description && <span className="chat-question-text block text-ui-md" style={{ color: 'var(--sol-text)' }}>{showHidden(description)}</span>}
          </span>
        </label>
      ))}
      <div className="chat-question-row flex items-start gap-2.5">
        {options.length > 0 && (
          <input
            type={type} name={name} checked={choice.other} aria-label="Something else"
            onChange={() => setOther(multiSelect ? !choice.other : true)}
          />
        )}
        <textarea
          rows={1}
          value={choice.text}
          maxLength={MAX_ANSWER}
          placeholder={options.length > 0 ? 'Something else' : 'Your answer'}
          aria-label={`Your own answer: ${withHeader && header ? `${header}, ` : ''}${question}`}
          onChange={e => setOther(e.target.value !== '', e.target.value)}
          className="chat-question-input flex-1 min-w-0 resize-none bg-transparent text-ui-xl outline-none"
        />
      </div>
      {choice.text.length >= MAX_ANSWER && (
        <p role="status" className="text-ui-md" style={{ color: 'var(--sol-status-warning)' }}>An answer has at most {MAX_ANSWER} characters. Check its end.</p>
      )}
    </fieldset>
  )
}
