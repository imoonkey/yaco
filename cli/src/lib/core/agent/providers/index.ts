import type { TuiProvider } from "./types.ts";
import { claudeProvider } from "./claude.ts";
import { codexProvider } from "./codex.ts";

// A Map, because an object also has the keys `toString` and `constructor`.
const REGISTRY = new Map<string, TuiProvider>([
  [claudeProvider.id, claudeProvider],
  [codexProvider.id, codexProvider],
]);

export function getProvider(id: string): TuiProvider {
  const provider = REGISTRY.get(id);
  if (!provider) {
    throw new Error(`Unknown provider: ${id}. Available: ${listProviderIds().join(", ")}`);
  }
  return provider;
}

export function listProviders(): TuiProvider[] {
  return [...REGISTRY.values()];
}

export function listProviderIds(): string[] {
  return [...REGISTRY.keys()];
}

export function hasProvider(id: string): boolean {
  return REGISTRY.has(id);
}

export type { TuiProvider } from "./types.ts";
