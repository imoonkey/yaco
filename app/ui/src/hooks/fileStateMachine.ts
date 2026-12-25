import type { FileState } from './workspaceTypes'
import { defaultFileState } from './workspaceTypes'

export type FileEvent =
  | { type: 'SERVER_SYNC'; content: string; revision: number; readOnly?: boolean }
  | { type: 'SERVER_MISSING' }
  | { type: 'EDIT'; draft: string; editedAt: number }
  | { type: 'SAVE_START' }
  | { type: 'SAVE_SUCCESS'; content: string; revision: number }
  | { type: 'SAVE_CONFLICT' }
  | { type: 'SAVE_ERROR' }
  | { type: 'ACCEPT_DISK'; content: string; revision: number; readOnly?: boolean }
  | { type: 'UNDO_ACCEPT'; draft: string; baseRevision: number | null; editedAt: number }
  | { type: 'LOAD_ERROR'; status: number; message: string }

const inSync = (state: FileState, { content, revision }: { content: string; revision: number }, readOnly: boolean | undefined): FileState => ({
  ...state, serverContent: content, serverRevision: revision, draft: null, baseRevision: revision, status: 'clean', loadError: null, readOnly,
})

export function fileTransition(state: FileState, event: FileEvent): FileState {
  switch (event.type) {
    case 'SERVER_MISSING':
      if (state.status === 'missing') return state
      return {
        ...state,
        serverContent: state.draft == null ? null : state.serverContent,
        serverRevision: state.draft == null ? null : state.serverRevision,
        status: 'missing',
        readOnly: false,
      }

    case 'SERVER_SYNC': {
      const readOnly = event.readOnly ?? false
      if (readOnly !== (state.readOnly ?? false)) state = { ...state, readOnly }

      // A conflict is about CONTENT: our own save also comes back through the watcher with a new
      // mtime.
      if (state.draft != null && state.status !== 'clean') {
        // The first read under a restored draft: the disk is still at the revision that the draft
        // started from.
        if (state.serverContent == null && state.baseRevision === event.revision) {
          return {
            ...state, serverContent: event.content, serverRevision: event.revision,
            status: state.status === 'saving' ? 'saving' : 'dirty', loadError: null,
          }
        }
        // Take the new revision, or the next save gets a 409. Not in a conflict: there the stale
        // base makes the user choose before Ctrl+S overwrites the disk.
        if (state.serverContent === event.content) {
          // Also a conflict whose file was away for a time.
          if (state.status === 'conflict' || (state.status === 'missing' && state.baseRevision !== state.serverRevision)) {
            return state.status === 'conflict' && state.serverRevision === event.revision
              ? state : { ...state, status: 'conflict', serverRevision: event.revision }
          }
          const status = state.status === 'missing' ? 'dirty' : state.status
          return status === state.status && state.baseRevision === event.revision && state.serverRevision === event.revision
            ? state : { ...state, status, baseRevision: event.revision, serverRevision: event.revision }
        }
        if (state.draft === event.content) return inSync(state, event, state.readOnly)
        return { ...state, serverContent: event.content, serverRevision: event.revision, status: 'conflict' }
      }

      if (state.serverContent === event.content && state.baseRevision === event.revision && state.serverRevision === event.revision && state.status === 'clean' && state.loadError == null) {
        return state
      }
      return inSync(state, event, state.readOnly)
    }

    case 'EDIT':
      return {
        ...state,
        draft: event.draft,
        status: state.status === 'conflict' || state.status === 'missing' ? state.status : 'dirty',
        editedAt: event.editedAt,
      }

    case 'SAVE_START':
      return { ...state, status: 'saving' }

    case 'SAVE_SUCCESS':
      // Text typed while the save was in flight stays as a draft.
      if (state.draft == null || state.draft === event.content) {
        return inSync(state, event, false)
      }
      return { ...state, serverContent: event.content, serverRevision: event.revision, baseRevision: event.revision, status: 'dirty', loadError: null, readOnly: false }

    case 'SAVE_CONFLICT':
      return { ...state, status: 'conflict' }

    case 'SAVE_ERROR':
      // What a read found on disk meanwhile stays: the same text, or a conflict.
      return state.status === 'saving' ? { ...state, status: 'dirty' } : state

    case 'ACCEPT_DISK':
      return inSync(state, event, event.readOnly)

    // Back in the conflict: the user chooses again.
    case 'UNDO_ACCEPT':
      return { ...state, draft: event.draft, baseRevision: event.baseRevision, status: 'conflict', editedAt: event.editedAt }

    case 'LOAD_ERROR': {
      // After a 413 the content is stale. Other errors pass, and must not blank an open file.
      const clearStale = event.status === 413 && state.draft == null
      return {
        ...state,
        serverContent: clearStale ? null : state.serverContent,
        loadError: { status: event.status, message: event.message },
      }
    }
  }
}

export function reconcileFile(
  prev: FileState | undefined,
  result: { content: string; revision: number; readOnly?: boolean } | null,
): FileState {
  const existing = prev ?? defaultFileState()
  if (!result) return fileTransition(existing, { type: 'SERVER_MISSING' })
  return fileTransition(existing, { type: 'SERVER_SYNC', ...result })
}
