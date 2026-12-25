import { historyField } from '@codemirror/commands'
import { EditorState, type Extension } from '@codemirror/state'

/** A tab that is not on screen has no editor. This keeps its undo history and its cursor. */
const MAX_KEPT = 20
const kept = new Map<string, unknown>()
const FIELDS = { history: historyField }

export function keepState(key: string, state: EditorState): void {
  kept.delete(key)
  kept.set(key, state.toJSON(FIELDS))
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
}

/** Its text can be older than the file. */
export function restoreState(key: string, extensions: Extension): EditorState | null {
  const json = kept.get(key)
  return json ? EditorState.fromJSON(json, { extensions }, FIELDS) : null
}
