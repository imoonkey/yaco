import { providerCatalog, type ProviderCatalogEntry } from "../../lib/core/agent/provider-catalog.ts";

export type { ProviderCatalogEntry };

export const runProviders = providerCatalog;

export function renderProviders(catalog: ProviderCatalogEntry[]): string {
  if (catalog.length === 0) return "(no providers)\n";
  const width = Math.max(...catalog.map((p) => p.id.length));
  return catalog.map((p) => `${p.id.padEnd(width)}  ${p.label} (${p.executable})`).join("\n") + "\n";
}
