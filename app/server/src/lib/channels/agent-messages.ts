/** Channel message reads, in process: `yaco-cli/core/agent/messages` is what
 *  `yaco agent messages` itself runs, so the filtering and index semantics are not a
 *  second copy. The reader takes the session, so this module reads its state file. */

import { readMessageRows, validateName } from 'yaco-cli/core/agent/messages'
import { isErr } from 'yaco-cli/core/result'
import { CliError } from 'yaco-cli/core/errors'
import { validateSessionName } from '../session-names'
import { readSessionState } from '../session-state'

/** The channel renders this as `messages failed: <message>`, the text of the CLI command. */
function messagesFailure(code: string, message: string): Error {
  return new Error(`yaco agent messages failed [${code}]: ${message}`)
}

/** Last `n` assistant **prose** messages (full text), oldest-first, read from
 *  the provider JSONL — never PTY capture. Filters to assistant `text` rows so
 *  they are what the agent actually said, not thinking or tool-call entries.
 *  Empty when there is no assistant prose yet. */
export async function lastAssistantMessages(
  handle: string,
  n: number,
): Promise<{ index: number; text: string }[]> {
  // Two guards, each with its own reply. `validateSessionName` guards the path that is
  // built here; `validateName` is the stricter alphabet of the CLI, without a dot.
  validateSessionName(handle)
  try {
    validateName(handle)
  } catch (e) {
    throw messagesFailure(e instanceof CliError ? e.code : 'INTERNAL', (e as Error).message)
  }

  const state = await readSessionState(handle)
  if (!state) throw messagesFailure('NOT_FOUND', `no live session named "${handle}"`)

  const rows = await readMessageRows(state, { role: 'assistant', type: 'text' })
  if (isErr(rows)) throw messagesFailure(rows.code, rows.message)

  return rows.value.slice(-Math.max(1, n)).map(r => ({ index: r.index, text: r.text }))
}
