/** What the input of a tool call is about, in one string. */

/** A string or string[] argument rendered as one line, or undefined when neither. */
function argString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string")) {
    return (value as string[]).join(" ");
  }
  return undefined;
}

/** The argument that names a call: Claude `command` (Bash) / `file_path` (Edit/Write),
 *  Codex `cmd` (`exec_command`), else the first string-ish one. */
export function keyArgument(toolInput: unknown): string | undefined {
  const input = toolInput && typeof toolInput === "object" ? (toolInput as Record<string, unknown>) : {};
  for (const value of [input.command, input.cmd, input.file_path, ...Object.values(input)]) {
    const arg = argString(value);
    if (arg) return arg;
  }
  return undefined;
}

const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
/** The fields that name what a call works on, the most telling first. Any other field can
 *  hold content, as the keys that Codex types into a process. */
const SUBJECT_FIELDS = ["command", "cmd", "file_path", "notebook_path", "pattern", "query", "url", "path", "description", "task_name"];

/** What a call works on, or "" when no known field says it. An edit of Codex is a patch, so
 *  its files name it. */
export function toolSubject(toolInput: unknown): string {
  const input = (toolInput ?? {}) as Record<string, unknown>;
  const subject = SUBJECT_FIELDS.map((field) => argString(input[field])).find((arg) => arg !== undefined) ?? "";
  if (!subject.startsWith("*** Begin Patch")) return subject;
  return [...subject.matchAll(PATCH_FILE)].map(([, file]) => file).join(", ");
}
