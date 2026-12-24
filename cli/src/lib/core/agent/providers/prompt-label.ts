import { parseAgentMessages } from "../agent-message.ts";

export function extractUserText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((b: { text?: string }) => b.text ?? "").join(" ");
  }
  return "";
}

function extractCommandArgs(text: string): string | null {
  const match = text.match(/<command-args>([\s\S]*?)<\/command-args>/);
  const args = match?.[1]?.trim();
  return args ? args : null;
}

function extractCommandName(text: string): string | null {
  const match = text.match(/<command-name>([\s\S]*?)<\/command-name>/);
  return match ? match[1]!.trim() || null : null;
}

const NOISE_BLOCKS =
  /<(system-reminder|local-command-caveat|local-command-stdout)>[\s\S]*?<\/\1>/gi;
const COMMAND_BLOCKS = /<command-(?:message|name|args)>[\s\S]*?<\/command-(?:message|name|args)>/gi;
/** They say nothing about the task, so the next prompt gives the label. */
const META_COMMANDS = new Set(["/rename", "/clear", "/compact", "/model", "/effort", "/login"]);

/** "" when it is only noise. Prose beside a command wins over the command. */
export function collapseUserMessage(raw: string): string {
  const sent = parseAgentMessages(raw);
  const stripped = (sent ? sent.map(({ text }) => text).join(" ") : raw).replace(NOISE_BLOCKS, "");
  const prose = stripped.replace(COMMAND_BLOCKS, "").replace(/\s+/g, " ").trim();
  if (prose) return prose;
  const name = extractCommandName(stripped);
  if (!name) return "";
  if (META_COMMANDS.has(name)) return "";
  const args = extractCommandArgs(stripped);
  return (args ? `${name} ${args}` : name).replace(/\s+/g, " ").trim();
}

/** Skips a text that only repeats the handle. It judges each text alone, so a reader can stop at
 * the first label. */
export function firstMeaningfulMessage(rawTexts: Iterable<string>, handle?: string): string | null {
  for (const raw of rawTexts) {
    const label = collapseUserMessage(raw);
    if (!label) continue;
    if (handle && handle.startsWith(label)) continue;
    return label;
  }
  return null;
}
