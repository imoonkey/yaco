/** Only the stores of yaco. The plans of the providers are passed back to their adapters and
 * never read here. -> See: `doc/main/cli/providers.md#project-move` */

import { readProjects, type Project } from "../paths/index.ts";
import { normalizePath } from "../paths/project-registry.ts";
import { updateProjects } from "./registry.ts";
import { listStateHandles, readState, statePath, updateState } from "../agent/session-state.ts";
import { getProvider, listProviders } from "../agent/providers/index.ts";
import type {
  ProjectMoveInputs,
  ProviderMovePlan,
} from "../agent/providers/types.ts";
import { translatePath, type MatchMode } from "./match.ts";

interface SessionPlanItem {
  file: string;
  handle: string;
  oldSessionPath: string;
  newSessionPath: string;
}

interface RegistryPlanItem {
  id: string;
  oldPath: string;
  newPath: string;
}

export interface MovePlan {
  oldPath: string;
  newPath: string;
  mode: MatchMode;
  sessions: SessionPlanItem[];
  registry: RegistryPlanItem[];
  providers: ProviderMovePlan[];
}

interface MoveCounts {
  sessions: number;
  registry: number;
  /** The keys come from `projectMove.countRows` of each provider. */
  [providerCountKey: string]: number;
}

interface MoveCountRow {
  label: string;
  count: number;
}

function emptyCounts(): MoveCounts {
  const counts: MoveCounts = { sessions: 0, registry: 0 };
  for (const provider of listProviders()) {
    for (const row of provider.projectMove?.countRows ?? []) {
      counts[row.key] = 0;
    }
  }
  return counts;
}

export function countsFor(plan: MovePlan): MoveCounts {
  const counts = emptyCounts();
  counts.sessions = plan.sessions.length;
  counts.registry = plan.registry.length;
  for (const providerPlan of plan.providers) {
    for (const [key, n] of Object.entries(providerPlan.counts)) counts[key] = n;
  }
  return counts;
}

/** A provider without a hit has rows with zero. */
export function moveCountRows(counts: MoveCounts): MoveCountRow[] {
  const rows: MoveCountRow[] = [
    { label: "yaco sessions", count: counts.sessions },
    { label: "yaco registry", count: counts.registry },
  ];
  for (const provider of listProviders()) {
    for (const row of provider.projectMove?.countRows ?? []) {
      rows.push({ label: row.label, count: counts[row.key] ?? 0 });
    }
  }
  return rows;
}

function planSessions(inputs: ProjectMoveInputs): SessionPlanItem[] {
  const items: SessionPlanItem[] = [];
  for (const handle of listStateHandles()) {
    const sp: unknown = readState(handle)?.sessionPath;
    if (typeof sp !== "string") continue;
    const next = translatePath(sp, inputs.oldPath, inputs.newPath, inputs.mode);
    if (next === null || next === sp) continue;
    items.push({
      file: statePath(handle),
      handle,
      oldSessionPath: sp,
      newSessionPath: next,
    });
  }
  return items;
}

function planRegistry(inputs: ProjectMoveInputs): RegistryPlanItem[] {
  let projects: Project[];
  try {
    projects = readProjects();
  } catch {
    // The move goes on without a malformed registry: `yaco install` reports it.
    return [];
  }
  const items: RegistryPlanItem[] = [];
  for (const p of projects) {
    const next = translatePath(p.path, inputs.oldPath, inputs.newPath, inputs.mode);
    if (next === null || next === p.path) continue;
    items.push({ id: p.name, oldPath: p.path, newPath: next });
  }
  return items;
}

function planProviders(inputs: ProjectMoveInputs): ProviderMovePlan[] {
  const plans: ProviderMovePlan[] = [];
  for (const provider of listProviders()) {
    const plan = provider.projectMove?.plan(inputs);
    if (plan) plans.push(plan);
  }
  return plans;
}

export function planMove(inputs: ProjectMoveInputs): MovePlan {
  return {
    oldPath: normalizePath(inputs.oldPath),
    newPath: normalizePath(inputs.newPath),
    mode: inputs.mode,
    sessions: planSessions(inputs),
    registry: planRegistry(inputs),
    providers: planProviders(inputs),
  };
}

export function applyPlan(plan: MovePlan): MoveCounts {
  const counts = emptyCounts();
  for (const item of plan.sessions) {
    const state = readState(item.handle);
    // Null for a session that another process moved meanwhile: that one stays as it is.
    if (state) updateState(state, (current) => (current.sessionPath === item.oldSessionPath ? { ...current, sessionPath: item.newSessionPath } : null));
    counts.sessions += 1;
  }
  if (plan.registry.length > 0) {
    updateProjects((projects) => {
      let moved = 0;
      const next = projects.map((p) => {
        const hit = plan.registry.find((r) => r.id === p.name && r.oldPath === p.path);
        if (!hit) return p;
        moved += 1;
        return { ...p, path: hit.newPath };
      });
      counts.registry = moved;
      return moved > 0 ? next : null;
    });
  }
  for (const providerPlan of plan.providers) {
    const provider = getProvider(providerPlan.provider);
    if (!provider.projectMove) continue;
    const applied = provider.projectMove.apply(providerPlan);
    for (const [key, n] of Object.entries(applied)) counts[key] = n;
  }
  return counts;
}

export function renderProviderSections(plan: MovePlan): string[] {
  const lines: string[] = [];
  for (const providerPlan of plan.providers) {
    const provider = getProvider(providerPlan.provider);
    if (!provider.projectMove) continue;
    lines.push(...provider.projectMove.renderText(providerPlan));
  }
  return lines;
}
