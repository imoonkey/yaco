/** In process: `yaco-cli/core/agent/messages` is what `yaco agent messages` itself runs. */

import { readMessageRows, validateName } from 'yaco-cli/core/agent/messages'
import { isErr } from 'yaco-cli/core/result'
import { CliError } from 'yaco-cli/core/errors'
import { validateSessionName } from '../session-names'
import { readSessionState } from '../session-state'

/** The channel renders this as `messages failed: <message>`, the text of the CLI command. */
function messagesFailure(code: string, message: string): Error {
  return new Error(`yaco agent messages failed [${code}]: ${message}`)
}

/** Oldest first, from the log of the provider and never from the screen. Only `text` rows: no
 * thinking and no tool calls. */
export async function lastAssistantMessages(
  handle: string,
  n: number,
): Promise<{ index: number; text: string }[]> {
  // Two guards, each with its own reply. `validateSessionName` guards the path that is built here;
  // `validateName` is the stricter alphabet of the CLI, without a dot.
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
