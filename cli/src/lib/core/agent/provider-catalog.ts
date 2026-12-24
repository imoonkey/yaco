/** Apart from the adapters, which reach tmux: `app/server` checks a start request against this
 * list in process. The adapters take their identity from here. -> See: `doc/main/cli/exports.md` */

export interface ProviderCatalogEntry {
  id: string;
  label: string;
  executable: string;
}

export const CLAUDE_IDENTITY = {
  id: "claude",
  label: "Claude",
  executable: "claude",
} as const satisfies ProviderCatalogEntry;

export const CODEX_IDENTITY = {
  id: "codex",
  label: "Codex",
  executable: "codex",
} as const satisfies ProviderCatalogEntry;

/** In the order in which the UI shows them. */
const CATALOG: readonly ProviderCatalogEntry[] = [CLAUDE_IDENTITY, CODEX_IDENTITY];

/** Copies, so that a caller cannot change the catalog. */
export function providerCatalog(): ProviderCatalogEntry[] {
  return CATALOG.map((entry) => ({ ...entry }));
}
