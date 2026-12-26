/** The scans of single providers are not exported: with a cap of its own, a caller could read a
 * whole provider home in the server. What touches tmux or the state files stays in the CLI. ->
 * See: `doc/main/cli/exports.md` */

export {
  isParentOf,
  isPathDescendantOrEqual,
  normalizeProjectPath,
  resolveProjectForPath,
  toSessionRow,
  type AgentSessionRow,
  type ProjectRef,
  type ProjectableSessionState,
} from "./projection.ts";

export { answerStart, closeAsk, readAsks, type Ask, type AskOption } from "./asks.ts";

export { buildDefaultSessionName, clampNotice, NOTICE_MAX } from "./model.ts";

export { displayWidth } from "./providers/screen-text.ts";

export { providerCatalog, type ProviderCatalogEntry } from "./provider-catalog.ts";

export {
  DEFAULT_HISTORY_LIMIT,
  readProjectHistory,
  type HistoryLiveSession,
} from "./providers/history.ts";

export type { HistorySession, HistoryWindow } from "./providers/types.ts";
