function argString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string")) {
    return (value as string[]).join(" ");
  }
  return undefined;
}

/** Claude has `command` or `file_path`, Codex `cmd`; else the first argument that is text. */
export function keyArgument(toolInput: unknown): string | undefined {
  const input = toolInput && typeof toolInput === "object" ? (toolInput as Record<string, unknown>) : {};
  for (const value of [input.command, input.cmd, input.file_path, ...Object.values(input)]) {
    const arg = argString(value);
    if (arg) return arg;
  }
  return undefined;
}

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
/** The most telling first. Any other field can hold content, as the keys that Codex types into a
 * process. */
const SUBJECT_FIELDS = ["command", "cmd", "file_path", "notebook_path", "pattern", "query", "url", "path", "description", "task_name"];

/** "" when no known field says it. An edit of Codex is a patch, so its files name it. */
export function toolSubject(toolInput: unknown): string {
  const input = (toolInput ?? {}) as Record<string, unknown>;
  const subject = SUBJECT_FIELDS.map((field) => argString(input[field])).find((arg) => arg !== undefined) ?? "";
  if (!subject.startsWith("*** Begin Patch")) return subject;
  return [...subject.matchAll(PATCH_FILE)].map(([, file]) => file).join(", ");
}
