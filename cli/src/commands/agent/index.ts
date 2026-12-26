import { readFileSync, statSync } from "fs";
import { resolve } from "path";
import { err, ok, type Result } from "../../lib/core/result.ts";
import { dual } from "../../lib/core/render.ts";
import { unknownSubcommand } from "../unknown-subcommand.ts";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { getProvider, hasProvider, listProviderIds } from "../../lib/core/agent/providers/index.ts";
import { validateName, withoutPrivate } from "../../lib/core/agent/model.ts";
import { isSlashCommand } from "../../lib/core/agent/agent-message.ts";
import { waitForInputEmptyThenSend } from "../../lib/core/agent/guarded-input.ts";
import { extractResume, firstWordIndex } from "../../lib/core/agent/providers/args.ts";
import { start, requireProviderExecutable } from "./start.ts";
import { sendExclusive } from "./send.ts";
import { answer, parseAnswerRequest } from "./answer.ts";
import { ask, ASK_USAGE, renderAsks } from "./ask.ts";
import { askParent } from "./ask-parent.ts";
import { interrupt } from "./interrupt.ts";
import { closeMenu } from "./close-menu.ts";
import { takeBack } from "./take-back.ts";
import { modelChoices, setModel } from "./model.ts";
import { continueStopped } from "./continue.ts";
import { capture } from "./capture.ts";
import { kill, killAll } from "./kill.ts";
import { markCrashed } from "./mark-crashed.ts";
import { rename } from "./rename.ts";
import { renderRestore, restore } from "./restore.ts";
import { status, renderStatus, list, renderChildren, renderList, listUnmanaged } from "./status.ts";
import { whoami } from "./whoami.ts";
import { HISTORY_USAGE, parseHistoryArgs, queryHistory, renderHistory } from "./history.ts";
import { runSummaries } from "./summaries.ts";
import { renderProviders } from "./providers.ts";
import { providerCatalog } from "../../lib/core/agent/provider-catalog.ts";
import { parseUsageArgs, runUsage, renderUsage, USAGE_USAGE } from "./usage.ts";
import { runAccount, ACCOUNT_USAGE } from "./account.ts";
import { runOutputCursor, runOutputFollow, parseOutputFollowArgs, OUTPUT_FOLLOW_USAGE } from "./output.ts";
import { parseMessagesArgs, runMessages, renderMessages, MESSAGES_USAGE } from "./messages.ts";
import {
  parseTimeoutMs,
  resolveResumeCursor,
  resolveSendWaitOrigin,
  waitForAgentCompletion,
  type WaitOrigin,
} from "./output.ts";
import { parseWaitArgs, WAIT_USAGE } from "./wait.ts";
import { waitForIdle } from "./wait-idle.ts";
import { handleHookEvent } from "./hook-event.ts";
import { handleHooksInstall } from "./hooks/install.ts";

const USAGE = `  yaco agent start <provider> ["prompt"] [-n|--name <handle>] [--wait [--timeout-ms <ms>]] [--json] [-- ...passthrough]
  yaco agent send <name> "message" [--wait [--timeout-ms <ms>]]
  yaco agent send <name> --stdin                (read message from stdin)
                          [--if-ready]         (refuse unless idle or processing)
                          [--conversation <id>] (refuse when the session has another one now)
                          [--draft]            (leave the text in the empty input box; the user sends it)
                          [--image <path>]     (attach an image file; can repeat)
                          [--scheduled]        (the prompt of a schedule: refuse unless it is idle; used by \`yaco schedule\`)
  yaco agent answer <name> --stdin              (answer the question on its screen: {"id","answers":[{"options":[0],"text"}]},
                                                 or the permission request: {"id","decision":"allow"|"deny"};
                                                 a refused plan can have a "text": what to change;
                                                 the user can allow a plan with the "row" of \`otherApproval\`;
                                                 \`status --json\` has the id and the options in \`prompt\`)
  ${ASK_USAGE}
  yaco agent ask-parent <name>                  (the app: tell the parent of a session about its permission request)
  yaco agent interrupt <name>                   (stop the current turn; refuses while a dialog is open)
  yaco agent close-menu <name>                  (one Escape to a menu that says that Escape closes it)
  yaco agent take-back <name> --stdin [--waiting]   (delete the text on stdin from the input box, if that is all it holds;
                                                 --waiting: Claude, first bring all messages that wait into the box)
  yaco agent model <name> [--set <model> --effort <effort>] [--json]
                                                (list the models of an idle session, or choose one for this session only)
  yaco agent continue <name>... | --all         (go on after the usage limit: closes its menu, then sends one message;
                                                 --all: each session that stopped there, only for the user)
  yaco agent wait <name> [--idle | --from-start | --cursor <token> --offset <bytes>] [--timeout-ms <ms>] [--json]
                                                (until it does not work any more; prints its last answer)
  yaco agent capture <name> [--lines <n>] [--strip-ansi true|false]
  yaco agent list [--all] [--path <p>] [--reconcile] [--json]
                                                (live sessions only; \`history\` has those that ended too)
  yaco agent list --children [<name>] [--json]  (the sessions that you, or <name>, started: how long each one rests,
                                                 what still runs in the background, and its last words)
  yaco agent status [<name> [--reconcile]] [--json]   (without a name: as list)
  yaco agent whoami [--json]
  yaco agent history [--path <project-path>|--all] [--since <when>] [--grep <text>] [--limit <n>] [--json]
                                                (old and live sessions; --grep: with this text in a message)
  yaco agent summaries [--path <project-path>] [--json]
  yaco agent providers [--json]
  yaco agent usage [provider] [--account <name>] [--fresh] [--json]
  yaco agent account list [provider] | save <provider> | use <provider> <name> [--json]
  yaco agent output-cursor <name> [--json]
  yaco agent output-follow <name> [--cursor <token>] [--offset <bytes>] [--json]
  yaco agent messages <name|id> [--index <i>|--summary] [--role r] [--type t,t] [--range a..b] [--last <n>] [--full|--preview[=N]] [--ts] [--json]
                                                (also of a session that has ended; --type text --last 20 --full: the conversation)
  yaco agent kill <name> [--if-unused] | --all  (--if-unused: only when it is idle, not open and has no message of the user; --all: each session at or below the current folder)
  yaco agent rename <old> <new>
  yaco agent restore [<name>...] [--dry-run] [--json]
                                                (resume the sessions that a crash of tmux or of the machine ended;
                                                 a name can also be that of a crashed session.
                                                 Not while another tool restores yaco sessions)
  yaco agent mark-crashed <name> --exit <code> --created-at <ts>   (called by the wrapper EXIT trap)
  yaco agent hooks install
  yaco agent hook-event <EventName>   (called by provider hook runner)`;

const START_NOTE = `Providers (start): ${listProviderIds().join(", ")}

\`start\` binds exactly four yaco flags: \`-n\`/\`--name <handle>\` (also
\`--name=<handle>\`), \`--json\`, \`--wait\` and \`--timeout-ms\`. EVERY other token,
before or after \`--\`, is forwarded verbatim to the provider CLI. So a mistyped
yaco flag is handed to the provider, and a provider that rejects it exits
immediately — reported here as "died during bootstrap (<provider> exited <n>)"
followed by what the provider itself printed, salvaged from the pane.

A provider whose executable is not on \$PATH is refused before any session is
created, naming it (\`yaco doctor\` reports which providers are available).
For the flags of a provider, run \`<provider> --help\` without yaco.`;

const READ_NOTE = `\`list\` and \`status\` are pure reads. \`--reconcile\` opts into the mutating
pass: GC confirmed-dead tombstones and persist stale-status corrections (the
app server's 60s loop is the intended reconcile caller).`;

const HELP = `yaco agent — tmux-backed agent sessions

Usage:
${USAGE}

${START_NOTE}

Use top-level shortcuts \`yaco claude ...\` / \`yaco codex ...\` to start a
session in one step. \`yaco agent <provider>\` (without 'start') is rejected.

${READ_NOTE}
`;

const NOTES: Record<string, string> = { start: START_NOTE, list: READ_NOTE, status: READ_NOTE };

function helpOf(sub: string): string {
  const lines = USAGE.match(new RegExp(`^  yaco agent ${sub} .*(\\n {4,}.*)*`, "gm")) ?? [];
  return ["Usage:", ...lines, ...(NOTES[sub] ? ["", NOTES[sub]] : []), ""].join("\n");
}

/** Subcommands without a help text of their own, where `--help` is a flag at any place. */
const HELP_ANYWHERE = new Set([
  "answer", "ask", "ask-parent", "capture", "close-menu", "continue", "interrupt", "kill", "list", "mark-crashed", "model", "rename", "restore", "status", "take-back", "whoami",
]);

const OWN_HELP = new Map([
  ["wait", WAIT_USAGE],
  ["summaries", "yaco agent summaries [--path <project-path>] [--json]\nThe first prompt of each live session."],
  ["messages", MESSAGES_USAGE],
  ["providers", "yaco agent providers [--json]"],
  ["usage", USAGE_USAGE],
  ["account", ACCOUNT_USAGE],
  ["output-cursor", "yaco agent output-cursor <name> [--json]"],
]);

/** `send` passes text on: after its first argument, `--help` is a part of the message. `start`
 * looks for it itself. */
function asksForHelp(sub: string, rest: string[]): boolean {
  const own = HELP_ANYWHERE.has(sub) ? rest : sub === "send" ? rest.slice(0, 1) : [];
  return own.some(isHelp);
}

const isHelp = (arg: string): boolean => arg === "--help" || arg === "-h";

interface ParsedSubArgs {
  positional: string[];
  options: {
    all: boolean;
    children: boolean;
    wait: boolean;
    timeoutMs?: number;
    lines?: number;
    stripAnsi: boolean;
    json: boolean;
    path?: string;
    stdin: boolean;
    ifReady: boolean;
    waiting: boolean;
    ifUnused: boolean;
    scheduled: boolean;
    draft: boolean;
    conversation?: string;
    images: string[];
    reconcile: boolean;
    dryRun: boolean;
    auto: boolean;
    model?: string;
    effort?: string;
  };
}

function emptyOpts(): ParsedSubArgs["options"] {
  return {
    all: false,
    children: false,
    wait: false,
    stripAnsi: true,
    json: false,
    stdin: false,
    waiting: false,
    ifReady: false,
    ifUnused: false,
    scheduled: false,
    draft: false,
    images: [],
    reconcile: false,
    dryRun: false,
    auto: false,
  };
}

function imagePath(arg: string | undefined): string {
  if (!arg || !statSync(arg, { throwIfNoEntry: false })?.isFile()) {
    throw new CliError(ErrCode.USAGE, `--image needs an image file, got: ${arg ?? "nothing"}`);
  }
  return resolve(arg);
}

function pathValue(arg: string | undefined): string {
  if (!arg) throw new CliError(ErrCode.USAGE, "--path needs a folder");
  return resolve(arg);
}

function lineCount(arg: string | undefined): number {
  if (!/^[1-9]\d{0,8}$/.test(arg ?? "")) {
    throw new CliError(ErrCode.USAGE, `--lines requires a positive integer, got: ${arg ?? "nothing"}`);
  }
  return Number(arg);
}

const SUB_FLAGS = {
  "_send-when-input-empty": ["--timeout-ms"],
  send: ["--stdin", "--if-ready", "--scheduled", "--draft", "--conversation", "--image", "--wait", "--timeout-ms"],
  answer: ["--stdin"],
  "ask-parent": [],
  interrupt: [],
  "close-menu": [],
  "take-back": ["--stdin", "--waiting"],
  model: ["--set", "--effort"],
  continue: ["--all"],
  capture: ["--lines", "--strip-ansi", "--wait"],
  kill: ["--all", "--if-unused"],
  list: ["--all", "--children", "--path", "--reconcile"],
  status: ["--reconcile"],
  whoami: [],
  summaries: ["--path"],
  providers: [],
  "output-cursor": [],
  rename: [],
  restore: ["--dry-run", "--auto"],
} satisfies Record<string, string[]>;

const VALUE_FLAGS = new Set(["--timeout-ms", "--conversation", "--image", "--lines", "--strip-ansi", "--path", "--set", "--effort"]);

/** After the first argument, a flag that is not theirs is a part of the text. */
const TEXT_SUBS = new Set(["_send-when-input-empty", "send"]);

function parseSubArgs(sub: keyof typeof SUB_FLAGS, argv: string[]): ParsedSubArgs {
  const flags = new Set<string>(["--json", ...SUB_FLAGS[sub]]);
  const parsed: ParsedSubArgs = { positional: [], options: emptyOpts() };
  const { positional, options } = parsed;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    if (!flags.has(flag) || (eq > 0 && !VALUE_FLAGS.has(flag))) {
      const isText = positional.length > 0 && TEXT_SUBS.has(sub);
      if (arg.startsWith("-") && !isText) {
        throw new CliError(ErrCode.USAGE, `unknown flag for 'agent ${sub}': ${arg}. Run \`yaco agent --help\`.`);
      }
      positional.push(arg);
      continue;
    }
    const value = (): string | undefined => (eq > 0 ? arg.slice(eq + 1) : argv[++i]);
    switch (flag) {
      case "--json": options.json = true; break;
      case "--all": options.all = true; break;
      case "--dry-run": options.dryRun = true; break;
      case "--auto": options.auto = true; break;
      case "--children": options.children = true; break;
      case "--if-unused": options.ifUnused = true; break;
      case "--wait": options.wait = true; break;
      case "--stdin": options.stdin = true; break;
      case "--waiting": options.waiting = true; break;
      case "--if-ready": options.ifReady = true; break;
      case "--scheduled": options.scheduled = true; break;
      case "--draft": options.draft = true; break;
      case "--reconcile": options.reconcile = true; break;
      case "--timeout-ms": options.timeoutMs = parseTimeoutMs(value()); break;
      case "--conversation": options.conversation = value(); break;
      case "--image": options.images.push(imagePath(value())); break;
      case "--lines": options.lines = lineCount(value()); break;
      case "--strip-ansi": options.stripAnsi = value() !== "false"; break;
      case "--path": options.path = pathValue(value()); break;
      case "--set": options.model = value(); break;
      case "--effort": options.effort = value(); break;
    }
  }
  return parsed;
}

async function runList({ json, all, path, reconcile }: ParsedSubArgs["options"], opts: { json: boolean }): Promise<Result<unknown>> {
  const rows = await list({ all, path, reconcile });
  return dual(json || opts.json, rows, () => renderList(rows, all ? listUnmanaged(rows) : []));
}

async function runChildren({ positional, options }: ParsedSubArgs, opts: { json: boolean }): Promise<Result<unknown>> {
  if (positional.length > 1 || options.all || options.path !== undefined || options.reconcile) {
    throw new CliError(ErrCode.USAGE, "yaco agent list --children [<name>] [--json]");
  }
  const lead = positional[0] ?? (await whoami())?.handle;
  if (!lead) throw new CliError(ErrCode.USAGE, "yaco agent list --children needs a name here: no agent calls it");
  const rows = await list({ childrenOf: lead });
  return dual(options.json || opts.json, rows, () => renderChildren(rows));
}

/** All that is not a flag of yaco goes to the provider. After `--` only `--json` does too. */
export function parseStartArgs(argv: string[]): {
  provider: string | undefined;
  passthrough: string[];
  json: boolean;
  wait: boolean;
  timeoutMs?: number;
} {
  const [provider, ...rest] = argv;
  const sepIdx = rest.indexOf("--");
  const end = sepIdx < 0 ? rest.length : sepIdx;

  let json = false;
  let wait = false;
  let timeoutMs: number | undefined;
  const passthrough: string[] = [];
  const take = (args: string[], isYacoSide: boolean): void => {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--json" && isYacoSide) json = true;
      else if (arg === "--wait") wait = true;
      else if (arg === "--timeout-ms") timeoutMs = parseTimeoutMs(args[++i]);
      else if (arg.startsWith("--timeout-ms=")) timeoutMs = parseTimeoutMs(arg.slice("--timeout-ms=".length));
      else passthrough.push(arg);
    }
  };
  take(rest.slice(0, end), true);
  take(rest.slice(end + 1), false);
  return { provider, passthrough, json, wait, timeoutMs };
}

export async function runStart(
  argv: string[],
  opts: { json: boolean },
): Promise<Result<unknown>> {
  const separator = argv.indexOf("--");
  if (argv.slice(0, separator < 0 ? argv.length : separator).some(isHelp)) return ok({ help: helpOf("start") });
  const { provider, passthrough, json, wait, timeoutMs } = parseStartArgs(argv);
  if (!provider) {
    throw new CliError(
      ErrCode.USAGE,
      "yaco agent start requires a provider (e.g. `yaco agent start claude`)",
    );
  }
  if (!hasProvider(provider)) {
    throw new CliError(
      ErrCode.USAGE,
      `unknown provider: ${provider}. Available: ${listProviderIds().join(", ")}`,
    );
  }
  // Before the search for the cursor, or a machine without the provider gets an error about the
  // cursor.
  requireProviderExecutable(getProvider(provider));

  if (wait) {
    // BEFORE the start: a resumed session waits from the end of its log, or its old answer returns.
    // `codex resume --last` names no id, so the others take only an answer from now on.
    let origin: WaitOrigin;
    const { valueFlags } = getProvider(provider).command;
    // Codex can write the old answers again at a fork, with the time of now.
    if (provider === "codex" && passthrough[firstWordIndex(passthrough, valueFlags)] === "fork") {
      throw new CliError(
        ErrCode.USAGE,
        'start --wait cannot tell the answer of a fork from an old one. Start it without --wait and without a prompt, then: yaco agent send <name> "message" --wait',
      );
    }
    const resumeId = extractResume(passthrough, valueFlags);
    if (resumeId) {
      const pre = await resolveResumeCursor(provider, resumeId, process.cwd());
      if (!pre) {
        throw new CliError(
          ErrCode.NOT_FOUND,
          `cannot resolve resume cursor for "${provider}" session "${resumeId}"`,
        );
      }
      origin = { kind: "cursor", token: pre.token, offset: pre.offset };
    } else {
      origin = { kind: "from-start", after: Date.now() };
    }
    const state = start(provider, passthrough);
    if (state.blockReason === "trust") {
      throw new CliError(ErrCode.CONFLICT, `session "${state.handle}" waits for a trust review; answer it in its terminal`);
    }
    const result = await waitForAgentCompletion(state.handle, origin, { timeoutMs });
    return dual(json || opts.json, result, () => result.text);
  }

  const state = start(provider, passthrough);
  return dual(json || opts.json, withoutPrivate(state), () => `${state.handle}\n${process.stdout.isTTY ? openHint(state.handle) : ""}`);
}

function openHint(handle: string): string {
  return process.env["TMUX"]
    ? `open it: tmux switch-client -t ${handle}\n`
    : `open it: tmux attach -t ${handle} (Ctrl+B, then D leaves it)\n`;
}

function readAllStdin(): string {
  return readFileSync(0, "utf-8");
}

export async function handleAgent(
  argv: string[],
  opts: { json: boolean },
): Promise<Result<unknown>> {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    return ok({ help: HELP });
  }

  const sub = argv[0] === "ls" ? "list" : argv[0]!;
  const rest = argv.slice(1);
  if (asksForHelp(sub, rest)) return ok({ help: helpOf(sub) });
  const ownHelp = OWN_HELP.get(sub);
  if (ownHelp !== undefined && rest.some(isHelp)) return ok({ help: `${ownHelp}\n` });

  if (hasProvider(sub)) {
    throw new CliError(
      ErrCode.USAGE,
      `\`yaco agent ${sub}\` is not a valid shortcut. ` +
        `Use \`yaco agent start ${sub} ...\` (canonical) or \`yaco ${sub} ...\` (top-level shortcut).`,
    );
  }

  switch (sub) {
    case "_send-when-input-empty": {
      const parsed = parseSubArgs("_send-when-input-empty", rest);
      const name = parsed.positional[0];
      const provider = parsed.positional[1];
      const createdAt = parsed.positional[2];
      const input = parsed.positional.slice(3).join(" ");
      if (!name || !provider || !createdAt || !input) {
        throw new CliError(
          ErrCode.USAGE,
          "yaco agent _send-when-input-empty <name> <provider> <created-at> <input>",
        );
      }
      validateName(name);
      if (!hasProvider(provider)) {
        throw new CliError(ErrCode.USAGE, `unknown provider: ${provider}`);
      }
      if (!isSlashCommand(input)) {
        throw new CliError(ErrCode.USAGE, "yaco agent _send-when-input-empty: only a slash command");
      }
      const result = waitForInputEmptyThenSend({ handle: name, provider, createdAt }, input, parsed.options.timeoutMs);
      return dual(
        parsed.options.json || opts.json,
        { result },
        () => `${result}\n`,
      );
    }

    case "start":
      return runStart(rest, opts);

    case "send": {
      const parsed = parseSubArgs("send", rest);
      const name = parsed.positional[0];
      if (!name) {
        throw new CliError(ErrCode.USAGE, 'yaco agent send <name> "message" | --stdin');
      }
      let message: string;
      if (parsed.options.stdin) {
        if (parsed.positional.length > 1) {
          throw new CliError(
            ErrCode.USAGE,
            "yaco agent send: --stdin and inline message are mutually exclusive",
          );
        }
        message = readAllStdin();
      } else {
        message = parsed.positional.slice(1).join(" ");
      }
      const { ifReady, scheduled, images, conversation, draft } = parsed.options;
      if (!message.trim() && images.length === 0) {
        throw new CliError(ErrCode.USAGE, 'the message is empty: yaco agent send <name> "message" | --stdin');
      }
      if (draft && (parsed.options.wait || scheduled || images.length > 0)) {
        throw new CliError(ErrCode.USAGE, "--draft sends nothing: use it without --wait, --scheduled and --image");
      }
      if (parsed.options.wait) {
        // BEFORE the send, because a fast reply can land between the send and the wait.
        const origin = await resolveSendWaitOrigin(name);
        await sendExclusive(name, message, { ifReady, scheduled, images, conversation });
        const result = await waitForAgentCompletion(name, origin, { timeoutMs: parsed.options.timeoutMs });
        return dual(parsed.options.json || opts.json, result, () => result.text);
      }
      await sendExclusive(name, message, { ifReady, scheduled, images, conversation, draft });
      return dual(
        parsed.options.json || opts.json,
        { [draft ? "draft" : "sent"]: { name, length: message.length } },
        () => `${draft ? "left in the input box of" : "sent to"} ${name} (${Buffer.byteLength(message)} bytes)\n`,
      );
    }

    case "answer": {
      const parsed = parseSubArgs("answer", rest);
      const name = parsed.positional[0];
      if (!name || parsed.positional.length !== 1 || !parsed.options.stdin) {
        throw new CliError(ErrCode.USAGE, "yaco agent answer <name> --stdin");
      }
      const request = parseAnswerRequest(readAllStdin());
      const sent = await answer(name, request);
      return dual(
        parsed.options.json || opts.json,
        sent ? {} : { already: true },
        () => ("show" in request ? `no answer was sent to ${name}\n` : sent ? `answered ${name}\n` : `${name} already has this answer\n`),
      );
    }

    case "ask": {
      const open = await ask(rest.filter((arg) => arg !== "--json"));
      return dual(opts.json || rest.includes("--json"), { open }, () => renderAsks(open));
    }

    case "ask-parent": {
      const parsed = parseSubArgs("ask-parent", rest);
      const name = parsed.positional[0];
      if (!name || parsed.positional.length !== 1) throw new CliError(ErrCode.USAGE, "yaco agent ask-parent <name>");
      const parent = await askParent(name);
      return dual(parsed.options.json || opts.json, { parent }, () => `asked ${parent}\n`);
    }

    case "interrupt": {
      const parsed = parseSubArgs("interrupt", rest);
      const name = parsed.positional[0];
      if (!name || parsed.positional.length !== 1) {
        throw new CliError(ErrCode.USAGE, "yaco agent interrupt <name>");
      }
      const stopped = await interrupt(name);
      return dual(
        parsed.options.json || opts.json,
        stopped,
        () => (stopped.interrupted ? `interrupted ${name}\n` : `${name} is not processing; nothing to interrupt\n`),
      );
    }

    case "take-back": {
      const { positional, options } = parseSubArgs("take-back", rest);
      const name = positional[0];
      if (!name || positional.length !== 1 || !options.stdin) throw new CliError(ErrCode.USAGE, "yaco agent take-back <name> --stdin [--waiting]");
      await takeBack(name, readAllStdin(), options);
      return dual(options.json || opts.json, { takenBack: true }, () => `the input box of ${name} is empty\n`);
    }

    case "close-menu": {
      const parsed = parseSubArgs("close-menu", rest);
      const name = parsed.positional[0];
      if (!name || parsed.positional.length !== 1) throw new CliError(ErrCode.USAGE, "yaco agent close-menu <name>");
      const closed = await closeMenu(name);
      return dual(
        parsed.options.json || opts.json,
        { closed },
        () => (closed ? `${name} shows its input box\n` : `${name} still shows a menu\n`),
      );
    }

    case "model": {
      const { positional: [name, ...others], options: { model, effort, json } } = parseSubArgs("model", rest);
      if (!name || others.length > 0 || (model === undefined) !== (effort === undefined)) {
        throw new CliError(ErrCode.USAGE, "yaco agent model <name> [--set <model> --effort <effort>]");
      }
      if (model !== undefined) {
        const chosen = await setModel(name, model, effort!);
        return dual(json || opts.json, { model, effort: chosen }, () => `${name} has ${model}${chosen ? ` ${chosen}` : ""}, for this session only\n`);
      }
      const choices = await modelChoices(name);
      return dual(json || opts.json, choices, () =>
        `${choices.models.map((row) => `${row.name}  ${row.detail}\n`).join("")}Efforts: ${choices.efforts.join(", ")}\n`);
    }

    case "continue": {
      const { positional: names, options } = parseSubArgs("continue", rest);
      if (options.all === names.length > 0) throw new CliError(ErrCode.USAGE, "yaco agent continue <name>... | --all");
      const { continued, failed } = await continueStopped(names);
      if (failed.length > 0) {
        const rows = failed.map(({ handle, error }) => `  ${handle}: ${error}`).join("\n");
        return err(ErrCode.CONFLICT, `${failed.length} not continued (${continued.length} continued)\n${rows}`, { continued, failed });
      }
      return dual(options.json || opts.json, { continued }, () => `continued ${continued.length ? continued.join(", ") : "none: no session stopped at its usage limit"}\n`);
    }

    case "restore": {
      const { positional: names, options } = parseSubArgs("restore", rest);
      if (options.auto && names.length > 0) throw new CliError(ErrCode.USAGE, "yaco agent restore --auto takes no name");
      const outcomes = await restore(names, options);
      return dual(options.json || opts.json, outcomes, () => renderRestore(outcomes));
    }

    case "wait": {
      const { handle, origin, timeoutMs } = parseWaitArgs(rest);
      const result = origin.kind === "idle"
        ? await waitForIdle(handle, { timeoutMs })
        : await waitForAgentCompletion(handle, origin, { timeoutMs, refuseOld: origin.kind === "from-start" });
      return dual(opts.json, result, () => result.text);
    }

    case "capture": {
      const parsed = parseSubArgs("capture", rest);
      const name = parsed.positional[0];
      if (!name) {
        throw new CliError(ErrCode.USAGE, "yaco agent capture <name> [--lines <n>]");
      }
      if (parsed.options.wait) {
        throw new CliError(
          ErrCode.USAGE,
          "yaco agent capture is a diagnostic snapshot. Use `yaco agent wait` for completion.",
        );
      }
      const output = await capture(name, {
        lines: parsed.options.lines,
        stripAnsiCodes: parsed.options.stripAnsi,
      });
      return ok({ text: output });
    }

    case "kill": {
      const parsed = parseSubArgs("kill", rest);
      const json = parsed.options.json || opts.json;
      if (parsed.options.all) {
        if (parsed.positional.length > 0 || parsed.options.ifUnused) {
          throw new CliError(ErrCode.USAGE, "yaco agent kill --all takes no name and no --if-unused");
        }
        const { killed, notKilled } = killAll();
        if (notKilled.length > 0) {
          const rows = notKilled.map(({ handle, error }) => `  ${handle}: ${error}`).join("\n");
          return err(ErrCode.CONFLICT, `${notKilled.length} not killed (${killed.length} killed)\n${rows}`, { killed, notKilled });
        }
        const count = `${killed.length} session${killed.length === 1 ? "" : "s"}`;
        return dual(json, { killed: "all" }, () => `killed ${count}${killed.map((h, i) => (i ? ", " : ": ") + h).join("")}\n`);
      }
      const name = parsed.positional[0];
      if (!name || parsed.positional.length !== 1) {
        throw new CliError(ErrCode.USAGE, "yaco agent kill <name> | --all");
      }
      kill(name, parsed.options.ifUnused);
      return dual(json, { killed: name }, () => `killed ${name}\n`);
    }

    case "mark-crashed": {
      const handle = rest[0];
      if (!handle) {
        throw new CliError(ErrCode.USAGE, "yaco agent mark-crashed <name> --exit <code> --created-at <ts>");
      }
      validateName(handle);
      let exitCode: number | undefined;
      let createdAt: string | undefined;
      for (let i = 1; i < rest.length; i++) {
        if (rest[i] === "--exit") exitCode = Number(rest[++i]);
        else if (rest[i] === "--created-at") createdAt = rest[++i];
      }
      if (exitCode === undefined || Number.isNaN(exitCode) || !createdAt) {
        throw new CliError(ErrCode.USAGE, "yaco agent mark-crashed <name> --exit <code> --created-at <ts>");
      }
      const marked = markCrashed(handle, exitCode, createdAt);
      return dual(opts.json, { marked, handle }, () => `${marked ? "marked crashed" : "no-op"}: ${handle}\n`);
    }

    case "list": {
      const parsed = parseSubArgs("list", rest);
      if (parsed.options.all && parsed.options.path !== undefined) {
        throw new CliError(
          ErrCode.USAGE,
          "yaco agent list: --all and --path are mutually exclusive",
        );
      }
      return parsed.options.children ? runChildren(parsed, opts) : runList(parsed.options, opts);
    }

    case "status": {
      const parsed = parseSubArgs("status", rest);
      const name = parsed.positional[0];
      if (name === undefined && !parsed.options.reconcile) return runList(parsed.options, opts);
      if (!name) throw new CliError(ErrCode.USAGE, "yaco agent status needs a name here. For all sessions: `yaco agent list --all`");
      const state = await status(name, { reconcile: parsed.options.reconcile });
      return dual(parsed.options.json || opts.json, withoutPrivate(state), () => renderStatus(state));
    }

    case "whoami": {
      const parsed = parseSubArgs("whoami", rest);
      if (parsed.positional.length > 0) {
        throw new CliError(ErrCode.USAGE, "yaco agent whoami [--json]");
      }

      const identity = await whoami();
      if (!identity) {
        throw new CliError(
          ErrCode.NOT_FOUND,
          "current process is not inside a yaco-managed agent session",
        );
      }

      return dual(parsed.options.json || opts.json, identity, () => identity.handle);
    }

    case "history": {
      const nonGlobal = rest.filter((a) => a !== "--json");
      if (nonGlobal.length === 1 && (nonGlobal[0] === "--help" || nonGlobal[0] === "-h")) {
        return ok({ help: `${HISTORY_USAGE}\n` });
      }
      const parsed = parseHistoryArgs(rest);
      const result = await queryHistory(parsed);
      return dual(parsed.json || opts.json, result, () => renderHistory(result, parsed.projectPath));
    }

    case "summaries": {
      const parsed = parseSubArgs("summaries", rest);
      const projectPath = parsed.options.path ?? process.cwd();
      return runSummaries(projectPath, parsed.options.json || opts.json);
    }

    case "messages": {
      const parsed = parseMessagesArgs(rest);
      const json = rest.includes("--json") || opts.json;
      const result = await runMessages(parsed);
      return dual(json, result, () => renderMessages(parsed, result));
    }

    case "providers": {
      const { options } = parseSubArgs("providers", rest);
      const catalog = providerCatalog();
      return dual(options.json || opts.json, catalog, () => renderProviders(catalog));
    }

    case "usage": {
      const args = parseUsageArgs(rest);
      const json = args.json || opts.json;
      const entries = await runUsage(args);
      return dual(json, entries, () => renderUsage(entries));
    }

    case "account": {
      return runAccount(rest, opts.json);
    }

    case "output-cursor": {
      const parsed = parseSubArgs("output-cursor", rest);
      const name = parsed.positional[0];
      if (!name) {
        throw new CliError(ErrCode.USAGE, "yaco agent output-cursor <name> [--json]");
      }
      const cursor = await runOutputCursor(name);
      return dual(parsed.options.json || opts.json, cursor, () => `${cursor.token} ${cursor.offset}\n`);
    }

    case "output-follow": {
      // Only alone: in `--cursor --help` it is a value, and must fail as USAGE.
      const nonGlobal = rest.filter((a) => a !== "--json");
      if (nonGlobal.length === 1 && (nonGlobal[0] === "--help" || nonGlobal[0] === "-h")) {
        return ok({ help: `${OUTPUT_FOLLOW_USAGE}\n` });
      }
      const followArgs = parseOutputFollowArgs(rest);
      // This stream writes its own frames; only an error before the first one gets the usual
      // envelope.
      const signal = { aborted: false };
      const abort = () => {
        signal.aborted = true;
      };
      process.once("SIGTERM", abort);
      process.once("SIGINT", abort);
      await runOutputFollow(
        followArgs,
        { write: (line) => process.stdout.write(line) },
        signal,
      );
      process.exit(0);
    }

    case "rename": {
      const parsed = parseSubArgs("rename", rest);
      const oldName = parsed.positional[0];
      const newName = parsed.positional[1];
      if (!oldName || !newName || parsed.positional.length !== 2) {
        throw new CliError(ErrCode.USAGE, "yaco agent rename <old-name> <new-name>");
      }
      const outcome = await rename(oldName, newName);
      const json = parsed.options.json || opts.json;
      if (!json) {
        for (const w of outcome.warnings) process.stderr.write(`warning: ${w}\n`);
      }
      return dual(
        json,
        {
          renamed: { from: oldName, to: newName },
          childSessions: outcome.childSessions,
          tasks: outcome.tasks,
          warnings: outcome.warnings,
        },
        () => `renamed '${oldName}' -> '${newName}'\n`,
      );
    }

    case "hooks": {
      const action = rest[0];
      if (!action || action === "--help" || action === "-h") {
        return ok({ help: "yaco agent hooks install\n" });
      }
      if (action !== "install") {
        throw new CliError(
          ErrCode.USAGE,
          `unknown subcommand: agent hooks ${action}. Run \`yaco agent hooks --help\`.`,
        );
      }
      return handleHooksInstall(rest.slice(1), opts.json);
    }

    case "hook-event":
      return handleHookEvent(rest);

    default:
      throw unknownSubcommand("agent", sub, HELP, " `yaco agent history --grep <text>` searches the text of all sessions.");
  }
}
