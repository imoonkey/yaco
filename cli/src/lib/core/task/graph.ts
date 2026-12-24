/** -> See: `doc/main/cli/task.md` */

import { CliError, ErrCode } from "../errors.ts";
import {
  DEFAULT_WORKSET,
  TERMINAL,
  isState,
  isWorkset,
  type State,
  type Task,
  type TaskGraph,
} from "./model.ts";
import { isAcceptCriteriaBlank } from "./validation.ts";

function fail(msg: string): never {
  throw new CliError(ErrCode.INVALID, msg);
}

export function childrenOf(tasks: TaskGraph, tid: string): string[] {
  return Object.keys(tasks).filter((k) => tasks[k]?.parent === tid);
}

export function hasChildren(tasks: TaskGraph, tid: string): boolean {
  return childrenOf(tasks, tid).length > 0;
}

/** `task` must be in `tasks` already. */
export function validateRefs(tasks: TaskGraph, tid: string, task: Task): void {
  if (task.parent === tid || task.depends.includes(tid)) fail("self-reference");
  const p = task.parent;
  if (p !== null && !(p in tasks)) fail(`parent '${p}' not found`);
  for (const d of task.depends) {
    if (!(d in tasks)) fail(`depends '${d}' not found`);
  }
}

/** First in the parent chains of `ids`, then in the depends graph. */
function* findCycles(tasks: TaskGraph, ids: string[]): Generator<{ kind: "parent" | "depends"; id: string }> {
  for (const tid of ids) {
    const visited = new Set<string>();
    let cur: string | null = tid;
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      const next: string | null | undefined = tasks[cur]?.parent;
      cur = next ?? null;
    }
    if (cur) yield { kind: "parent", id: cur };
  }
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  const found = new Set<string>();
  const dfs = (t: string): void => {
    color.set(t, GRAY);
    for (const d of tasks[t]?.depends ?? []) {
      if (color.get(d) === GRAY) found.add(d);
      else if (!color.has(d)) dfs(d);
    }
    color.set(t, BLACK);
  };
  for (const t of Object.keys(tasks)) {
    if (!color.has(t)) dfs(t);
  }
  for (const id of found) yield { kind: "depends", id };
}

export function checkCycles(tasks: TaskGraph): void {
  for (const { kind, id } of findCycles(tasks, Object.keys(tasks))) {
    fail(`cycle in ${kind === "parent" ? "parent chain" : "depends"}: ${id}`);
  }
}

export function validateState(
  tasks: TaskGraph,
  tid: string,
  oldState: State | undefined,
  newState: string,
): void {
  if (!isState(newState)) fail(`invalid state '${newState}'`);
  if (hasChildren(tasks, tid) && newState !== oldState) {
    fail(
      "cannot set state on milestone task (state derived from children: " +
        "ready until a child moves, running while any child is open, done once " +
        "all children end) — set the child's state instead; " +
        "see doc/main/cli/task.md",
    );
  }
  if (newState === "running" && oldState !== "running") {
    for (const d of tasks[tid]?.depends ?? []) {
      const ds = tasks[d]?.state;
      if (!ds || !TERMINAL.has(ds)) {
        fail(`depends '${d}' not terminal (state=${ds ?? "?"})`);
      }
    }
  }
}

/** `states` is never empty. When all children are cancelled, no work was completed, so it is not
 * `done`. A milestone with a blocked child is in progress: only a leaf is `blocked`. */
function stateFromChildren(states: State[]): State {
  if (states.every((s) => s === "cancelled")) return "cancelled";
  if (states.every((s) => TERMINAL.has(s))) return "done";
  if (states.every((s) => s === "ready")) return "ready";
  return "running";
}

/** In one pass: a search for the children of each task would be quadratic. */
function childIndex(tasks: TaskGraph): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const [tid, task] of Object.entries(tasks)) {
    const pid = task.parent;
    if (pid === null || pid === undefined || !(pid in tasks)) continue;
    const kids = children.get(pid);
    if (kids) kids.push(tid);
    else children.set(pid, [tid]);
  }
  return children;
}

/** From the children up, because a parent depends on what its child settles on, and not on what
 * the file has. A stack and no recursion, because the depth is input. `open` stops a loop of
 * parents: a task that is on the stack counts with its recorded state. */
function settledMilestoneStates(tasks: TaskGraph): Map<string, State> {
  const children = childIndex(tasks);
  const milestones = new Map<string, State>();
  const settled = new Set<string>();
  const open = new Set<string>();
  const stateOf = (tid: string): State => milestones.get(tid) ?? tasks[tid]!.state;

  for (const start of children.keys()) {
    if (settled.has(start)) continue;
    const stack = [start];
    while (stack.length > 0) {
      const tid = stack[stack.length - 1]!;
      const kids = children.get(tid);
      if (!kids || settled.has(tid)) {
        // A leaf, or a milestone that another walk finished.
        settled.add(tid);
        open.delete(tid);
        stack.pop();
      } else if (!open.has(tid)) {
        open.add(tid);
        for (const c of kids) if (!settled.has(c) && !open.has(c)) stack.push(c);
      } else {
        milestones.set(tid, stateFromChildren(kids.map(stateOf)));
        settled.add(tid);
        open.delete(tid);
        stack.pop();
      }
    }
  }
  return milestones;
}

/** The state of a milestone comes only from its children, so each load and each change makes it
 * again. All of them, because a task that moves changes two chains. */
export function deriveMilestoneStates(tasks: TaskGraph): void {
  for (const [tid, state] of settledMilestoneStates(tasks)) tasks[tid]!.state = state;
}

export interface ValidationProblems {
  cycles: { kind: "parent" | "depends"; id: string }[];
  dangling: { id: string; kind: "parent" | "depends"; ref: string }[];
  selfReference: string[];
  missingAC: string[];
  invalidState: { id: string; state: unknown }[];
  invalidWorkset: { id: string; workset: unknown }[];
  milestoneRollup: {
    id: string;
    recordedState: State;
    impliedState: State;
    reason: string;
  }[];
  /** Old data and no structural error. -> See `ValidationReport.malformed` */
  staleBlockReason: { id: string; state: unknown; blockReason: unknown }[];
}

export interface ValidationReport {
  ok: boolean;
  /** A structural error, which no later write repairs. `doctor` fails only on this and not on
   * `!ok`, so that an old `blockReason` cannot stop `yaco install`. */
  malformed: boolean;
  details?: ValidationProblems;
}

export function validateGraph(
  tasks: TaskGraph,
  scope?: { id: string },
): ValidationReport {
  const ids = scope ? collectParentChain(tasks, scope.id) : Object.keys(tasks);
  const set = new Set(ids);
  const milestones = settledMilestoneStates(tasks);
  const problems: ValidationProblems = {
    cycles: [],
    dangling: [],
    selfReference: [],
    missingAC: [],
    invalidState: [],
    invalidWorkset: [],
    milestoneRollup: [],
    staleBlockReason: [],
  };

  for (const tid of ids) {
    const t = tasks[tid];
    if (!t) continue;

    if (!isState(t.state)) problems.invalidState.push({ id: tid, state: t.state });
    const workset = t.workset ?? DEFAULT_WORKSET;
    if (!isWorkset(workset)) {
      problems.invalidWorkset.push({ id: tid, workset: t.workset });
    }

    if (t.parent === tid || t.depends.includes(tid)) {
      problems.selfReference.push(tid);
    }
    if (t.parent !== null && t.parent !== undefined && !(t.parent in tasks)) {
      problems.dangling.push({ id: tid, kind: "parent", ref: t.parent });
    }
    for (const d of t.depends ?? []) {
      if (!(d in tasks)) {
        problems.dangling.push({ id: tid, kind: "depends", ref: d });
      }
    }
    const implied = milestones.get(tid);
    if (implied === undefined && isAcceptCriteriaBlank(t.acceptCriteria)) {
      problems.missingAC.push(tid);
    }

    // From an old version or an edit by hand. Only reported: the reason was written by somebody, so
    // a read must not drop it. The next `task set` on the task does.
    if (t.blockReason !== undefined && t.state !== "blocked") {
      problems.staleBlockReason.push({
        id: tid,
        state: t.state,
        blockReason: t.blockReason,
      });
    }

    // `loadTaskStore` makes the states again, but a caller of the exported `loadTasks` can have a
    // graph where nobody did.
    if (implied !== undefined && isState(t.state) && implied !== t.state) {
      problems.milestoneRollup.push({
        id: tid,
        recordedState: t.state,
        impliedState: implied,
        reason: `milestone state '${t.state}' is not what its children imply ('${implied}')`,
      });
    }
  }

  // Report no cycle outside of the scope.
  problems.cycles = [...findCycles(tasks, ids)].filter(({ id }) => set.has(id));

  const { staleBlockReason, ...structural } = problems;
  const malformed = Object.values(structural).some((list) => list.length > 0);

  const hasAny = malformed || staleBlockReason.length > 0;

  return hasAny ? { ok: false, malformed, details: problems } : { ok: true, malformed: false };
}

/** With `id` itself. */
export function collectParentChain(tasks: TaskGraph, id: string): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = id;
  while (cur && !seen.has(cur) && cur in tasks) {
    chain.push(cur);
    seen.add(cur);
    const next: string | null | undefined = tasks[cur]?.parent;
    cur = next ?? null;
  }
  return chain;
}
