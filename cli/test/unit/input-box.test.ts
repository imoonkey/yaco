/** The input box parser over screens captured from Claude Code 2.1.357 and Codex
 *  0.180.0 with `tmux capture-pane -e`. */

import { rowsOfOwnText } from "../../src/lib/core/agent/providers/input-box.ts";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  closePopup,
  hasTypedInput,
  imageMarks,
  inputBoxOpen,
  inputImageMarks,
  isInputEmpty,
  readInputBox,
  showsDraft,
  suggestedReply,
} from "../../src/lib/core/agent/providers/input-box.ts";

const RULE = "\x1b[38;5;244m──────────\x1b[39m";
const claude = (box: string) => [
  "\x1b[38;5;240m\x1b[48;5;254m❯ \x1b[38;5;16mAn earlier message\x1b[39m\x1b[49m", "", "● Done", "", RULE, box, RULE, "  live  Sonnet", "",
].join("\n");
const CODEX_GLYPH = "\x1b[1m›\x1b[0m\x1b[38;2;91;110;118m\x1b[48;2;242;236;217m ";
const codex = (box: string) => [
  "\x1b[1;2m› \x1b[0m\x1b[38;2;93;113;121mAn earlier message", "", "• Done", "", box, "", "\x1b[39m\x1b[49m  live · master", "",
].join("\n");

const GHOST = "\x1b[39m❯\u00a0\x1b[38;5;240mRun the tests again.\x1b[39m";

/** A star right before the text, one after it, and a row of them below the box. */
const starry = (style: string, text: string) => codex(
  `\x1b[1m›\x1b[0m\x1b[38;2;194;198;188m\x1b[48;2;242;236;217m⠁${style}\x1b[38;2;91;110;118m${text}\x1b[0m\x1b[38;2;216;215;201m⡀\x1b[38;2;91;110;118m  \n`
  + "      \x1b[38;2;234;230;212m⠄\x1b[38;2;91;110;118m  \x1b[38;2;218;217;202m⠠",
);

it("the stars of a new Codex thread are no text, and hide none", () => {
  expect(isInputEmpty(starry("\x1b[2m", "Ask Codex to do anything"), "codex")).toBe(true);
  expect(readInputBox(starry("", "fix the tests"), "codex")).toEqual({ text: "fix the tests", placeholder: false });
  // A star in the first column below the box.
  expect(inputBoxOpen(`${codex(CODEX_GLYPH)}\n\x1b[2m⠄\x1b[0m`, "codex")).toBe(true);
});

describe("an empty box", () => {
  it.each([
    ["claude", claude("\x1b[39m❯\u00a0")],
    ["claude", claude('\x1b[39m❯\u00a0\x1b[2mTry "fix lint errors"\x1b[0m')],
    ["claude", claude(GHOST)],
    ["claude", claude("\x1b[38;5;240m❯\u00a0Press up to edit queued messages\x1b[39m")],
    ["claude", claude("\x1b[38;5;248m❯\u00a0\x1b[7m\x1b[39mP\x1b[0;2mress up to edit queued messages\x1b[0m")],
    ["claude", claude("\x1b[2m❯\u00a0\x1b[0;7mP\x1b[0;2mress up to edit queued messages\x1b[0m")],
    ["claude", claude("\x1b[39m❯\u00a0\x1b[38;2;102;102;102mRun it\x1b[39m")],
    ["claude", claude("\x1b[39m❯\u00a0\x1b[90mRun it\x1b[39m")],
    ["codex", codex(CODEX_GLYPH)],
    ["codex", codex(`${CODEX_GLYPH}\x1b[2mAsk Codex to do anything\x1b[0m`)],
  ])("%s %#", (provider, screen) => {
    expect(isInputEmpty(screen, provider)).toBe(true);
    expect(hasTypedInput(screen, provider)).toBe(false);
  });
});

it("the rule below a Codex box is not its text", () => {
  const box = (text: string) => `${"─".repeat(20)}\n\x1b[1m›\x1b[0m ${text}\n${"─".repeat(20)}\n  live · master`;
  expect(readInputBox(box(""), "codex")).toEqual({ text: "", placeholder: false });
  expect(readInputBox(box("\x1b[2mAsk Codex to do anything\x1b[0m"), "codex")?.placeholder).toBe(true);
  expect(readInputBox(box("typed\n  below"), "codex")?.text).toBe("typed\nbelow");
});

describe("typed text", () => {
  it.each([
    ["claude", claude("\x1b[39m❯\u00a0typed in terminal"), "typed in terminal"],
    ["claude", claude("\x1b[38;5;240m❯\u00a0\x1b[39mtyped while it works"), "typed while it works"],
    ["claude", claude("\x1b[39m❯\u00a0/comp"), "/comp"],
    // The cursor that Claude draws is on the first character.
    ["claude", claude("\x1b[39m❯\u00a0\x1b[7mt\x1b[0myped"), "typed"],
    ["claude", claude("\x1b[39m❯\u00a0\x1b[7mt\x1b[0m"), "t"],
    // Colour 7 is no cursor.
    ["claude", claude("\x1b[39m❯\u00a0\x1b[38;5;7mt\x1b[2myped\x1b[0m"), "typed"],
    ["claude", claude("\x1b[39m❯\u00a0\x1b[38;5;210mu\x1b[38;5;216ml\x1b[38;5;222mtrathink\x1b[39m"), "ultrathink"],
    ["claude", claude("\x1b[39m❯\u00a0line one\n  line two"), "line one\nline two"],
    ["claude", claude("\x1b[39m❯\u00a0\n  line two"), "line two"],
    ["claude", claude("\x1b[39m❯\u00a0\n\n  after two blank lines"), "after two blank lines"],
    // The box is gray while Claude works; the typed text on its second line is not.
    ["claude", claude("\x1b[38;5;240m❯\u00a0\n  \x1b[39mtyped below"), "typed below"],
    ["codex", codex(`${CODEX_GLYPH}K-one: reply GAMMA.\n  K-two: reply DELTA.`), "K-one: reply GAMMA.\nK-two: reply DELTA."],
    ["codex", codex(`${CODEX_GLYPH}first\n  ›`), "first\n›"],
    // A theme whose text colour is a pure gray.
    ["codex", codex("\x1b[1m›\x1b[0m\x1b[38;2;90;90;90m typed"), "typed"],
    ["codex", codex(`${CODEX_GLYPH}1. first\n  2. second`), "1. first\n2. second"],
    // Text sent now would run as a shell command.
    ["claude", claude("\x1b[38;5;20m!\u00a0"), "!"],
    ["codex", codex("\x1b[1m\x1b[38;5;9m!\x1b[0m ls"), "! ls"],
  ])("%s %#", (provider, screen, text) => {
    expect(readInputBox(screen, provider)).toEqual({ text, placeholder: false });
    expect(hasTypedInput(screen, provider)).toBe(true);
    expect(isInputEmpty(screen, provider)).toBe(false);
  });
});

describe("recorded screens", () => {
  const folder = (name: string) => new URL(`../fixtures/screens/${name}/`, import.meta.url);
  const screens = (name: string) => readdirSync(folder(name)).map((file) =>
    [file, file.split("-")[0]!, readFileSync(new URL(file, folder(name)), "utf-8")] as const);

  it.each(screens("dialog"))("%s has no open box", (_file, provider, screen) => {
    expect(inputBoxOpen(screen, provider)).toBe(false);
  });
  it.each(screens("box"))("%s has an open box", (_file, provider, screen) => {
    expect(inputBoxOpen(screen, provider)).toBe(true);
  });

  it("an open box further up does not count", () => {
    const [box, dialog] = ["box/claude-empty-wide", "dialog/claude-single-open"]
      .map((file) => readFileSync(new URL(`../fixtures/screens/${file}.ansi`, import.meta.url), "utf-8"));
    expect(inputBoxOpen(`${box}\n${dialog}`, "claude")).toBe(false);
    expect(inputBoxOpen(claude("❯\u00a0"), "claude")).toBe(true);
    expect(inputBoxOpen(`${claude("❯\u00a0")}\nSelect a model\n  ❯ 1. Default`, "claude")).toBe(false);
    expect(inputBoxOpen(`${codex(CODEX_GLYPH)}\n\x1b[1m› 1. Yes\n\x1b[0m  2. No`, "codex")).toBe(false);
  });
});

it("a screen without a box is neither empty nor typed", () => {
  for (const provider of ["claude", "codex", "shell"]) {
    expect(readInputBox("some output\n$ ", provider)).toBeNull();
    expect(isInputEmpty("some output", provider)).toBe(false);
    expect(hasTypedInput("some output", provider)).toBe(false);
  }
});

describe("suggested reply", () => {
  it("is the dim text of an empty Claude box", () => {
    expect(suggestedReply(claude(GHOST), "claude")).toBe("Run the tests again.");
    expect(suggestedReply(claude("\x1b[39m❯\u00a0\x1b[2mRun the tests again.\x1b[0m"), "claude")).toBe("Run the tests again.");
  });

  it.each([
    ["nothing", "\x1b[39m❯\u00a0"],
    ["text that the user typed", "\x1b[39m❯\u00a0Run the tests again."],
    ["the example hint", '\x1b[39m❯\u00a0\x1b[2mTry "fix lint errors"\x1b[0m'],
    ["the queue hint", "\x1b[38;5;240m❯\u00a0Press up to edit queued messages\x1b[39m"],
    ["a reply that a narrow pane cut off", "\x1b[39m❯\u00a0\x1b[2mSecond colour: reply with t…\x1b[0m"],
  ])("is not %s", (_what, box) => {
    expect(suggestedReply(claude(box), "claude")).toBeNull();
  });

  it("is never the static hint of Codex", () => {
    expect(suggestedReply(codex(`${CODEX_GLYPH}\x1b[2mAsk Codex to do anything\x1b[0m`), "codex")).toBeNull();
  });
});

it.each([
  ["run $review", "run $review "],
  ["$review", "$review "],
  ["read @src/a.ts", "read @src/a.ts "],
  ["$review the diff", "$review the diff"],
  ["/compact", "/compact"],
  ["mail me@home", "mail me@home"],
])("closes the popup of Codex that takes the Enter: %j", (message, typed) => {
  expect(closePopup(message, "codex")).toBe(typed);
  expect(closePopup(message, "claude")).toBe(message);
});

describe("image marks", () => {
  const RULE = "─".repeat(20);
  const CODEX_PROMPT = "\x1b[1m›\x1b[0m ";
  it.each([
    ["none", "look", 0],
    ["two", "look [Image #3] [Image #4]", 2],
    ["a mark that a line breaks", "look [Image #3] [Image\n  #4]", 2],
    ["those inside the text too", "explain [Image #1] please\n  [Image #3]", 2],
  ])("counts %s", (_what, text, count) => {
    const history = "❯ old [Image #1]\n  ⎿  [Image #1]\n● ok";
    expect(inputImageMarks(`${history}\n${RULE}\n❯\u00a0${text}\n${RULE}\n  status`, "claude")).toBe(count);
    expect(inputImageMarks(`› old [Image #1]\n\n${CODEX_PROMPT}${text}\n\n  probe · main`, "codex")).toBe(count);
  });

  it("counts below a blank line, which ends the box of Codex", () => {
    expect(inputImageMarks(`${CODEX_PROMPT}one\n\n  two [Image #1]\n\n  probe · main`, "codex")).toBe(1);
  });

  it("counts none without an open box", () => {
    expect(inputImageMarks(`${RULE}\n [Image #1]\n ❯ 1. Yes\n${RULE}`, "claude")).toBe(0);
    expect(inputImageMarks("  [Image #1]\n› 1. Yes", "codex")).toBe(0);
  });

  it("counts those that a message has as text", () => {
    expect(imageMarks("a [Image #1] b [Image\n#2] [image]")).toBe(2);
  });
});

describe("showsDraft", () => {
  const recorded = (name: string) => readFileSync(new URL(`../fixtures/screens/box/${name}.ansi`, import.meta.url), "utf-8");
  const TALL = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of a long message with some width so that it wraps on a phone`).join("\n");
  const rule = "─".repeat(40);
  const claude = (text: string, footer = "  status") => `${rule}\n❯ ${text}\n${rule}\n${footer}`;
  const HEADER = '<yaco-message from="w-1">\n';
  const MESSAGE = `${HEADER}one two\nthree\n</yaco-message>`;

  it.each([
    ["claude", "claude-tall-draft"], ["codex", "codex-tall-draft"], ["codex", "codex-ruled-tall-narrow"], ["codex", "codex-chunked-wide"],
  ])("compares the end of a scrolled draft: %s %s", (provider, name) => {
    const shown = name === "codex-ruled-tall-narrow" ? TALL.split("\n").slice(0, 25).join("\n") : TALL;
    expect(showsDraft(recorded(name), provider, shown)).toBe(true);
    expect(showsDraft(recorded(name), provider, `${shown}\none more`)).toBe(false);
  });

  it("knows a draft that pushed the upper rule off the pane", () => {
    const short = `  two and three\n  </yaco-message>\n${rule}\n  status`;
    expect(showsDraft(short, "claude", `${HEADER}one two and\nthree\n</yaco-message>`)).toBe(true);
    expect(showsDraft(`❯ <yaco-message from="w-1">\n  one ${short.trimStart()}`, "claude", `${HEADER}one two and\nthree\n</yaco-message>`)).toBe(true);
    expect(showsDraft(short, "claude", HEADER)).toBe(false);
    expect(showsDraft(`● Old text\n${short}`, "claude", `${HEADER}one two and\nthree\n</yaco-message>`)).toBe(false);
  });

  it("wants the whole text, also when the part that shows ends like it", () => {
    expect(showsDraft(claude('<yaco-message from="w-1">\n  one t\n  wo\n  three\n  </yaco-message>'), "claude", MESSAGE)).toBe(true);
    expect(showsDraft(claude('<yaco-message from="w-1">'), "claude", MESSAGE)).toBe(false);
    expect(showsDraft(claude("one two\n  three\n  </yaco-message>"), "claude", MESSAGE)).toBe(false);
  });

  const fixture = (path: string) => readFileSync(new URL(`../fixtures/screens/${path}.ansi`, import.meta.url), "utf-8");
  it.each([
    ["claude", "dialog/claude-perm-two-agents", "Bash"], ["codex", "dialog/codex-perm-two-agents", "👍"], ["codex", "box/codex-empty-narrow", "Ask"],
  ])("sees no draft in a dialog or an empty box: %s %s", (provider, path, text) => {
    expect(showsDraft(fixture(path), provider, text)).toBe(false);
  });

  it("misses a last part without letters", () => {
    expect(showsDraft(claude("one\n  two"), "claude", "one\ntwo\n👍")).toBe(false);
    expect(showsDraft(claude("one\n  two\n  👍"), "claude", "one\ntwo\n👍")).toBe(true);
    expect(showsDraft(codex("\x1b[1m›\x1b[0m one"), "codex", "one\nlive")).toBe(false);
  });

  it("knows a draft of Codex with blank lines, and a command with a hint", () => {
    expect(showsDraft(codex("\x1b[1m›\x1b[0m \n\n  hello\n\n  you"), "codex", "\n\nhello\n\nyou")).toBe(true);
    expect(showsDraft(claude("/compact [instructions]"), "claude", "/compact")).toBe(true);
    expect(showsDraft(claude("! ls"), "claude", "!ls")).toBe(true);
  });

  it("refuses the end of a scrolled draft when a line before ends in the same way", () => {
    const pane = `${"  1234567890\n".repeat(3)}${rule}\n  status`;
    expect(showsDraft(pane, "claude", "1234567890\n".repeat(10))).toBe(false);
    expect(showsDraft(pane, "claude", `start\n${"1234567890\n".repeat(3)}`)).toBe(true);
    expect(showsDraft(pane, "claude", `start${"1234567890".repeat(9)}\n`)).toBe(true);
  });

  it("reads a scrolled draft of Codex with a blank first row", () => {
    const pane = codex("\x1b[1m›\x1b[0m   \x1b[2m↑\x1b[0m\n  row 19\n  row 20");
    expect(showsDraft(pane, "codex", "row 18\n\nrow 19\nrow 20")).toBe(true);
    expect(hasTypedInput(pane, "codex")).toBe(true);
    expect(isInputEmpty(pane, "codex")).toBe(false);
  });

  it("compares signs that a TUI uses too", () => {
    expect(showsDraft(claude(""), "claude", "!")).toBe(false);
    expect(showsDraft(claude(""), "claude", "⠿")).toBe(false);
    expect(showsDraft(claude("› explain this"), "claude", "› explain this")).toBe(true);
    expect(showsDraft(codex("\x1b[1m›\x1b[0m › explain this"), "codex", "› explain this")).toBe(true);
    expect(showsDraft(codex("\x1b[1m›\x1b[0m CPU usage ↑"), "codex", "CPU usage ↑")).toBe(true);
  });

  it("takes a path that became an image", () => {
    expect(showsDraft(claude("[Image #1]"), "claude", "/tmp/a.png\nmore words")).toBe(false);
    expect(showsDraft(claude("[Image #1] more words"), "claude", "/tmp/a.png\nmore words")).toBe(true);
    expect(showsDraft(claude("[Image #2]"), "claude", "/u/a.png")).toBe(true);
    expect(showsDraft(claude(""), "claude", "/u/a.png")).toBe(false);
  });
});

it("our own text is a part from its start on, and from anywhere only after a deletion", () => {
  const rows = (typed: string, isRest?: boolean) => rowsOfOwnText(`────\n❯ ${typed}\n────\n`, "claude", "one\ntwo\nthree", isRest);
  expect([rows("one"), rows("one\n  tw"), rows(""), rows("two"), rows("mine", true)]).toEqual([1, 2, 0, null, null]);
  expect(rows("two\n  three", true)).toBe(2);
});
