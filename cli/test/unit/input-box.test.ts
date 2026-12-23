/** The input box parser over screens captured from Claude Code 2.1.357 and Codex
 *  0.180.0 with `tmux capture-pane -e`. */

import { describe, expect, it } from "vitest";
import { attachedImages, typedMarks, closePopup, hasTypedInput, isInputEmpty, readInputBox, suggestedReply } from "../../src/lib/core/agent/providers/input-box.ts";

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
});

describe("an empty box", () => {
  it.each([
    ["claude", claude("\x1b[39m❯\u00a0")],
    ["claude", claude('\x1b[39m❯\u00a0\x1b[2mTry "fix lint errors"\x1b[0m')],
    ["claude", claude(GHOST)],
    ["claude", claude("\x1b[38;5;240m❯\u00a0Press up to edit queued messages\x1b[39m")],
    ["claude", claude("\x1b[39m❯\u00a0\x1b[38;2;102;102;102mRun it\x1b[39m")],
    ["claude", claude("\x1b[39m❯\u00a0\x1b[90mRun it\x1b[39m")],
    ["codex", codex("› ")],
    ["codex", codex(`${CODEX_GLYPH}\x1b[2mAsk Codex to do anything\x1b[0m`)],
  ])("%s %#", (provider, screen) => {
    expect(isInputEmpty(screen, provider)).toBe(true);
    expect(hasTypedInput(screen, provider)).toBe(false);
  });
});

describe("typed text", () => {
  it.each([
    ["claude", claude("\x1b[39m❯\u00a0typed in terminal"), "typed in terminal"],
    ["claude", claude("\x1b[38;5;240m❯\u00a0\x1b[39mtyped while it works"), "typed while it works"],
    ["claude", claude("\x1b[39m❯\u00a0/comp"), "/comp"],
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
    ["codex", "› 1. Trust and continue\n  2. Exit", "1. Trust and continue\n2. Exit"],
  ])("%s %#", (provider, screen, text) => {
    expect(readInputBox(screen, provider)).toEqual({ text, placeholder: false });
    expect(hasTypedInput(screen, provider)).toBe(true);
    expect(isInputEmpty(screen, provider)).toBe(false);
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

describe("attached images", () => {
  const RULE = "─".repeat(20);
  it.each([
    ["none", "❯ look", 0],
    ["two", "❯ look [Image #3] [Image #4]", 2],
    ["a mark that a line breaks", "❯ look [Image #3] [Image\n  #4]", 2],
    ["those of the input, not of the text before them", "❯ [Image #1] and [Image #2]\n  look [Image #3]", 1],
    ["not those of history", "❯ [Image #1] [Image #2]\n  ⎿  [Image #1]\n● ok\n❯ look", 0],
  ])("counts %s", (_what, screen, count) => {
    expect(attachedImages(`${screen}\n${RULE}\n  status`, "claude")).toBe(count);
  });

  it("counts below a blank line, which ends the box of Codex", () => {
    expect(attachedImages("› one\n\n  two [Image #1]\n\n  probe · main", "codex")).toBe(1);
  });

  it("knows the marks that a message ends with", () => {
    expect(typedMarks("a [Image #1] b")).toBe(0);
    expect(typedMarks("a [Image #1] [Image #2]\n")).toBe(2);
  });
});
