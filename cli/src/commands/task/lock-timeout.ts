/** For tests, so that they do not wait 10 s for a LOCK. Read only here, because this is none
 * of the three names that an exported module may read. -> See: `doc/main/cli/exports.md` */

export function taskLockTimeoutMs(): number | undefined {
  const raw = process.env["YACO_TASK_LOCK_TIMEOUT_MS"];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
