/** The one conversation of a schedule with `session: "same"`. -> See: `doc/main/app/ui/schedules.md` */

import { realpathSync } from "node:fs";

import { isResolvedSessionId, type SessionState } from "../agent/model.ts";
import { sessionIdOfStart } from "../agent/origin.ts";
import { getProvider } from "../agent/providers/index.ts";
import { followSession, readStates, sessionOwners } from "../agent/session-state.ts";
import { checkSessionAlive } from "../agent/tmux.ts";
import type { Project } from "../paths/index.ts";
import type { Schedule } from "./model.ts";
import { scheduledText, sendScheduled } from "./send.ts";
import { startSession } from "./start.ts";
import { exclusive, writeRun } from "./store.ts";
import { readRuns, sessionOf, type Run } from "./view.ts";

interface Conversation {
  run: Run;
  handle: string;
  sessionId?: string;
  /** Not there when it is closed or crashed. */
  session?: SessionState;
}

/** After a restart of the computer, the state can be there without its session. */
const isLive = ({ status, handle }: SessionState): boolean => status !== "crashed" && checkSessionAlive(handle) !== false;

export async function lastConversation(id: string): Promise<Conversation | null> {
  const run = (await readRuns(id)).find(({ createdAt }) => createdAt !== undefined);
  if (!run) return null;
  const states = readStates();
  const own = sessionOf(run, states);
  // The live session first: the user can have opened another conversation in it.
  const sessionId = [own?.sessionId, run.sessionId].find(isResolvedSessionId) ?? sessionIdOfStart(run.createdAt!);
  const session = [own, ...(sessionId ? sessionOwners(states, sessionId) : [])].find((state) => state && isLive(state));
  return { run, handle: own?.handle ?? run.session!, sessionId, session };
}

export type GoneOn = { session: SessionState } | { refusal: string } | { newBecause?: string };

export async function goOn(schedule: Schedule, project: Project): Promise<GoneOn> {
  const last = await lastConversation(schedule.id);
  if (!last) return {};
  const { run, handle, sessionId, session } = last;
  if ((session?.provider ?? run.provider ?? schedule.provider) !== schedule.provider) return { newBecause: "the agent changed" };
  const cwd = realpathSync(project.path);
  if (session ? session.sessionPath !== cwd : run.project !== project.name) return { newBecause: "the project changed" };
  if (sessionId && !run.sessionId) await exclusive(() => writeRun(schedule.id, { ...run, sessionId }));

  if (session) {
    const refusal = await sendScheduled(session, schedule.prompt);
    if (refusal === null) return { session };
    const present = followSession(session);
    if (present && isLive(present)) {
      return { refusal: session.idleReason === "limit" ? `the usage limit stopped the last run: ${refusal}` : refusal };
    }
  }
  if (!sessionId) return { newBecause: "the conversation of the last run is not known" };
  const target = { handle, provider: schedule.provider, sessionPath: cwd, sessionId, pid: 0, status: "idle", createdAt: "" } as const;
  if (!await getProvider(schedule.provider).output?.logExists(target)) return { newBecause: "the conversation of the last run is gone" };
  try {
    return { session: await startSession(schedule.provider, handle, project.path, scheduledText(schedule.prompt), sessionId) };
  } catch (err) {
    return { newBecause: `the conversation of the last run did not open: ${err instanceof Error ? err.message : err}` };
  }
}
