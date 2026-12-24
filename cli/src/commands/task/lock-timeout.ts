/** For tests, so that they do not wait 10 s for a LOCK. Read only here, because an exported
 * module must not read the environment. -> See: `doc/main/cli/exports.md` */

/** Undefined keeps `DEFAULT_TASK_LOCK_TIMEOUT_MS`. A bad value is ignored. */
export function taskLockTimeoutMs(): number | undefined {
  const raw = process.env["YACO_TASK_LOCK_TIMEOUT_MS"];
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}
