import { closeAsk, readAsks, type Ask } from 'yaco-cli/core/agent'

/** The words that the user saw, and that it was a tap: the user did not type them. The CLI allows only
 * one line with no hidden characters. */
export const answerText = ({ question, options }: Ask, option: number): string => `> ${question}\nTapped in the bell: ${options[option]!.label}`

const sending = new Set<string>()

/** False: another tap sends it now or has sent it. The row goes only after the agent has the answer. */
export async function sendAnswer(ask: Ask, option: number, send: (text: string) => Promise<void>): Promise<boolean> {
  const key = `${ask.sessionId}.${ask.id}.${ask.at}` // Not the name: a rename can come between.
  if (sending.has(key)) return false
  sending.add(key)
  try {
    if (!(await readAsks(ask.sessionId)).some(({ id, at }) => id === ask.id && at === ask.at)) return false
    await send(answerText(ask, option))
  } finally {
    sending.delete(key)
  }
  sending.add(key) // Until its file is gone: a failed delete must not bring a second answer.
  // By the version: the answer can be the first prompt after Claude moved the conversation to another id.
  for (const { sessionId, id, at } of await readAsks()) {
    if (id === ask.id && at === ask.at) await closeAsk(sessionId, id, at)
  }
  sending.delete(key)
  return true
}
