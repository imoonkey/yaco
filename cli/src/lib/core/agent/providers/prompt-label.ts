import { parseAgentMessages } from "../agent-message.ts";
import { clampNotice } from "../model.ts";

export function extractUserText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((b: { text?: string }) => b.text ?? "").join(" ");
  }
  return "";
}

export function tagText(text: string, tag: string): string {
  return new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1]?.trim() ?? "";
}

const NOISE_BLOCKS =
  /<(system-reminder|local-command-caveat|local-command-stdout)>[\s\S]*?<\/\1>/gi;
const COMMAND_BLOCKS = /<command-(?:message|name|args)>[\s\S]*?<\/command-(?:message|name|args)>/gi;
const META_COMMANDS = new Set(["/rename", "/clear", "/compact", "/model", "/effort", "/login"]);

export function collapseUserMessage(raw: string): string {
  const sent = parseAgentMessages(raw);
  const stripped = (sent ? sent.map(({ text }) => text).join(" ") : raw).replace(NOISE_BLOCKS, "");
  const prose = stripped.replace(COMMAND_BLOCKS, "").replace(/\s+/g, " ").trim();
  if (prose) return prose;
  const name = tagText(stripped, "command-name");
  if (META_COMMANDS.has(name)) return "";
  return name && `${name} ${tagText(stripped, "command-args")}`.replace(/\s+/g, " ").trim();
}

/** A list has hundreds of labels, and a prompt can have megabytes. */
const LABEL_MAX = 1000;

/** The first cut keeps the split into code points small. */
export const clampLabel = (text: string): string => clampNotice(text.slice(0, 4 * LABEL_MAX), LABEL_MAX);

export function firstMeaningfulMessage(rawTexts: Iterable<string>, handle?: string): string | null {
  for (const raw of rawTexts) {
    const label = collapseUserMessage(raw);
    if (!label) continue;
    if (handle && handle.startsWith(label)) continue;
    return clampLabel(label);
  }
  return null;
}
