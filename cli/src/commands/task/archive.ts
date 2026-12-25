import { type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import { loadTaskStore } from "../../lib/core/task/index.ts";
import { archiveTask } from "../../lib/core/task/archive.ts";
import { withLock } from "../../lib/core/task/lock.ts";
import { saveTaskStore } from "../../lib/core/task/store.ts";
import { taskLockTimeoutMs } from "./lock-timeout.ts";
import { existingTasksPath, type TaskOpts } from "./paths.ts";

export async function runArchive(
  id: string,
  opts: TaskOpts,
): Promise<Result<unknown>> {
  const tasksPath = existingTasksPath(opts.repo);
  let archivedCount = 0;

  await withLock(
    tasksPath,
    async () => {
      const store = await loadTaskStore(tasksPath);
      archivedCount = archiveTask(store.tasks, id).length;
      saveTaskStore(store);
    },
    { command: `yaco task archive ${id}`, timeoutMs: taskLockTimeoutMs() },
  );

  return dual(
    opts.json,
    { archivedCount, workset: "archive" },
    () => `archived ${archivedCount} task${archivedCount === 1 ? "" : "s"}\n`,
  );
}
