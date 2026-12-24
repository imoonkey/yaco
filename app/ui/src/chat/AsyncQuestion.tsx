// The choices of a question that does not stop the agent. The composer stays open below
// it: any message is an answer, so a choice goes out as one.
// -> See: doc/main/app/ui/chat-view.md#questions-beside-the-work
import { QuestionFields } from './QuestionFields'
import { showHidden } from './showHidden'
import { isComplete, NO_CHOICE, updateChatSession, useChatSession, type PromptChoice } from './sessionStore'
import type { AskedQuestion } from './transcript'

/** The terminal takes a paste that is the path of an image as the image, and gets a paste for
 *  each line and for each 500 characters. So each of these starts with the prefix. */
const withPrefix = (prefix: string, text: string) =>
  (text.match(/.{1,400}/gu) ?? []).map(part => prefix + part).join('\n')

const inQuote = (title: string, answer: string) => `${withPrefix('> ', showHidden(title))}\n${withPrefix('Answer: ', answer)}`

/** The agent writes the options. One like this is no command, and names no file with an
 *  extension, also not as a URL: only that can be an image. */
const PLAIN = /^[\p{L}\p{N}][^.%]*$/u

export interface AsyncQuestionProps {
  handle: string
  /** Names this question over all logs. */
  id: string
  questions: AskedQuestion[]
  /** Null while no message can go out. */
  onAnswer: ((text: string) => void) | null
}

export function AsyncQuestion({ handle, id, questions, onAnswer }: AsyncQuestionProps) {
  return questions.length === 1
    ? <Choices question={questions[0]!} onAnswer={onAnswer} />
    : <SeveralQuestions handle={handle} id={id} questions={questions} onAnswer={onAnswer} />
}

/** With no options there is only the composer. */
function Choices({ question: { title, options }, onAnswer }: { question: AskedQuestion } & Pick<AsyncQuestionProps, 'onAnswer'>) {
  if (options.length === 0) return null
  return (
    <div role="group" aria-label={`Answers: ${title}`} data-testid="chat-choices" className="flex flex-wrap gap-2 pt-2">
      {options.map((option, i) => {
        const label = showHidden(option) // What is sent is what the button says.
        return (
          <button
            key={i} type="button" disabled={!onAnswer}
            onClick={() => onAnswer?.(PLAIN.test(label) ? label : inQuote(title, label))}
            className="chat-plain-button chat-choice px-3 text-left text-ui-md font-medium cursor-pointer"
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}

/** One message for all: after the first one the agent would go on without the others. */
function SeveralQuestions({ handle, id, questions, onAnswer }: AsyncQuestionProps) {
  const { choices } = useChatSession(handle)
  const list = choices[id] ?? questions.map(() => NO_CHOICE)
  const choose = (index: number, choice: PromptChoice) =>
    updateChatSession(handle, s => ({ choices: { ...s.choices, [id]: list.map((held, i) => (i === index ? choice : held)) } }))
  const answers = () => questions.map(({ title, options }, i) => {
    const { other, text, options: [picked] } = list[i]!
    return inQuote(title, other ? text.trim() : showHidden(options[picked!]!))
  }).join('\n\n')
  return (
    <div role="group" aria-label="Questions of the agent" data-testid="chat-choices" className="chat-blocked mt-2 px-3 py-2.5 flex flex-col gap-3">
      {questions.map(({ title, options }, i) => (
        <QuestionFields
          key={i} withHeader={false} disabled={!onAnswer} choice={list[i]!} onChoose={choice => choose(i, choice)}
          question={{ header: '', question: title, options: options.map(label => ({ label, description: '' })), multiSelect: false }}
        />
      ))}
      <div className="flex items-center justify-end gap-3">
        <p className="text-ui-md" style={{ color: 'var(--sol-text)' }}>{list.filter(isComplete).length}/{questions.length} answered</p>
        <button
          type="button" disabled={!onAnswer || !list.every(isComplete)} onClick={() => onAnswer?.(answers())}
          className="chat-primary-button chat-question-button px-3 text-ui-md font-medium cursor-pointer"
        >
          Send answers
        </button>
      </div>
    </div>
  )
}
