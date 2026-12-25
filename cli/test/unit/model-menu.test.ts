import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { chooseModel, listModels, type MenuTerminal } from "../../src/lib/core/agent/choose-model.ts";
import { ErrCode } from "../../src/lib/core/errors.ts";
import { readModelMenu } from "../../src/lib/core/agent/providers/model-menu.ts";

vi.mock("../../src/lib/core/sleep.ts", () => {
  const now = Date.now.bind(Date);
  let slept = 0;
  Date.now = () => now() + slept;
  return { sleepSync: (ms: number) => { slept += ms; } };
});

const read = (path: string) => readFileSync(new URL(`../fixtures/screens/${path}.ansi`, import.meta.url), "utf-8");
const CONFLICT = expect.objectContaining({ code: ErrCode.CONFLICT });

describe("the reader", () => {
  const CLAUDE = ["Default (recommended)", "Opus 5.6", "Fable 5.2", "Sonnet 5.6", "Haiku 5.5"];
  const CODEX = ["GPT-6.3 Astra", "GPT-6.2 Astra", "GPT-6.2 Sol", "GPT-6.1 Terra", "GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Sol", "GPT-6 Luna", "GPT-5.6 Luna"];
  it.each([
    ["claude-model-wide", { kind: "models", at: 3, more: false, effort: "medium" }, CLAUDE],
    ["claude-model-family-wide", { kind: "models", at: 1, more: false, effort: "medium" }, CLAUDE],
    ["claude-model-family-narrow", { kind: "models", at: 1, more: false, effort: "medium" }, CLAUDE],
    ["claude-model-max-wide", { kind: "models", at: 1, more: false, effort: "max" }, CLAUDE],
    ["claude-model-narrow", { kind: "models", at: 3, more: false, effort: "medium" }, CLAUDE],
    ["codex-model-wide", { kind: "models", at: 0, more: true, effort: null }, CODEX.slice(0, 8)],
    ["codex-models-end-wide", { kind: "models", at: 7, more: false, effort: null }, CODEX.slice(1)],
    ["codex-efforts-wide", { kind: "efforts", model: "GPT-6 Luna", isCurrent: false, at: 1, more: false }, ["Low", "Medium", "High", "Extra high", "More reasoning…"]],
    ["codex-efforts-current-wide", { kind: "efforts", model: "GPT-6.3 Astra", isCurrent: true, at: 3, more: false }, ["Low", "Medium", "High", "Extra high", "Persistent", "More reasoning…"]],
  ])("%s", (name, menu, rows) => {
    const shown = readModelMenu(read(`dialog/${name}`), name.split("-")[0]!);
    expect(shown).toMatchObject(menu);
    expect(shown).toHaveProperty("rows", rows.map((row) => expect.objectContaining({ name: row })));
  });
  it("a row with the family only has its model in the detail", () => {
    const row = { number: 5, name: "Haiku 5.5", detail: "Fastest for quick answers" };
    expect(readModelMenu(read("dialog/claude-model-family-wide"), "claude")).toHaveProperty("rows.4", row);
  });
  it("below the rows it knows one paragraph about the chosen row, of any length, and no other text", () => {
    const words = "For complex work and everyday tasks";
    const menu = (text: string) => readModelMenu(read("dialog/claude-model-family-narrow").replace(words, text), "claude");
    expect(menu("For complex work and\n  everyday tasks")).toEqual(menu(words));
    expect(menu(words)).toHaveProperty("kind", "models");
    expect(menu(`${words}\n\n  Billed as extra usage.`)).toBeNull();
    const between = read("dialog/claude-model-family-narrow").replace(/^.*4\. .*Sonnet/m, (row) => `  Billed as extra usage.\n${row}`);
    expect(between).toContain("Billed");
    expect(readModelMenu(between, "claude")).toBeNull();
  });
  it("a detail over two rows is one text", () => {
    expect(readModelMenu(read("dialog/claude-model-narrow"), "claude")).toHaveProperty("rows.1.detail", "For complex work and everyday tasks");
  });
  it("the question if the model changes names it", () => {
    expect(readModelMenu(read("dialog/claude-menu-switch"), "claude")).toEqual({ kind: "switch", model: "Sonnet 5.6" });
  });
  it.each([
    ["two models", "Yes, switch to Sonnet 5.6", "Yes, switch to Opus 5.6"],
    ["another cursor", "❯", " "],
    ["another text", "slower and use more tokens", "billed in another way"],
    ["another title", "Switch model?", "Switch account?"],
  ])("a question with %s is not known", (_name, from, to) => {
    const screen = read("dialog/claude-menu-switch").replace(/\x1b\[[\d;]*m/g, "");
    expect(screen).toContain(from);
    expect(readModelMenu(screen.replaceAll(from, to), "claude")).toBeNull();
  });
  it.each(["claude-perm-bash", "claude-menu-login", "claude-menu-config", "claude-limit-wide", "codex-menu-perm", "codex-perm-bash", "codex-plan-wide"])("%s is no menu of models", (name) => {
    expect(readModelMenu(read(`dialog/${name}`), name.split("-")[0]!)).toBeNull();
  });
});

/** A TUI that works as the recorded ones: a digit or an Enter saves the default of all sessions. */
function fakeTui(provider: "claude" | "codex", { asks = null as string | null, breaksAt = -1, current = "", top = 4, single = false, efforts: shownEfforts = "" } = {}) {
  const models = provider === "claude" ? ["Default (recommended)", "Opus 5.6", "Sonnet 5.6", "Haiku 5.5"] : Array.from({ length: 10 }, (_, i) => `GPT-${i + 1} Luna`);
  const efforts = provider === "claude" ? ["Low", "Medium", "High", "xHigh", "Max"] : ["Low", "Medium", "High", "Extra high", "More reasoning…"];
  const tui = { view: "box", row: 2, effort: 1, keys: [] as string[], set: null as string | null, saved: false };
  const SIZE = 8;
  const box = read(`box/${provider}-empty-${provider === "claude" ? "wide" : "narrow"}`);
  const rows = (names: string[], at: number, mark: string, first = 0) => names.slice(first, first + SIZE).map((name, i) => `${first + i === at ? mark : mark.replace(/\S/, " ")} ${first + i + 1}. ${name}  Some words`);
  const views: Record<string, () => string> = {
    box: () => box,
    broken: () => "  Something new\n\n  y to allow",
    models: () => provider === "claude"
      ? ["▔▔▔▔▔▔", "  Select model", "  Your pick is the default for new sessions. For other models, use --model.", "", ...rows(models, tui.row, "  ❯"), "    ▸   More models", "", `  ● ${efforts[tui.effort]} effort ←/→ to adjust`, "", ...(tui.effort === 4 ? ["  May use excessive tokens resulting in long response times or", "  overthinking. Use sparingly for the hardest tasks."] : []), "  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel"].join("\n")
      : ["  Select Model and Effort", "", ...(tui.row >= SIZE ? ["↑"] : []), ...rows(models, tui.row, "›", Math.max(tui.row - SIZE + 1, 0)), ...(tui.row < models.length - 1 && models.length > SIZE ? ["↓"] : []), "", "  enter select · esc back"].join("\n"),
    efforts: () => [`  Select Reasoning Level for ${shownEfforts || models[tui.row]}`, "", ...rows(efforts, tui.effort, "›"), "", current === efforts[tui.effort] ? "  enter session · esc back" : "  enter default · s session · esc back"].join("\n"),
    switch: () => ["▔▔▔▔▔▔", "  Switch model?", "  Your next response will be slower and use more tokens", "", `  This conversation is cached for the current model. Switching to ${asks} means the full history gets re-read.`, "", `  ❯ 1. Yes, switch to ${asks}`, "    2. No, go back", "", "  enter to confirm · esc to cancel"].join("\n"),
  };
  const done = () => { tui.view = "box"; tui.set = `${models[tui.row]} ${efforts[tui.effort]}`; };
  const terminal: MenuTerminal = {
    provider,
    opensEfforts: () => !single,
    look: () => views[tui.view]!(),
    open() { tui.view = "models"; },
    press(key) {
      tui.keys.push(key);
      if (tui.keys.length === breaksAt) { tui.view = "broken"; return; }
      const [names, field] = tui.view === "efforts" ? [efforts, "effort" as const] : [models, "row" as const];
      const step = { Up: -1, Down: 1 }[key as string];
      if (tui.view === "switch") {
        if (key === "Enter") done();
        else tui.view = "models";
      } else if (step) tui[field] = (tui[field] + step + names.length) % names.length;
      else if (key === "Left") tui.effort = Math.max(tui.effort - 1, 0);
      else if (key === "Right") tui.effort = Math.min(tui.effort + 1, top);
      else if (key === "Escape") tui.view = tui.view === "efforts" ? "models" : "box";
      else if (key === "s" && (tui.view === "efforts" || provider === "claude")) { if (asks) tui.view = "switch"; else done(); }
      else if (key === "Enter" && tui.view === "models" && provider === "codex") tui.view = "efforts";
      else tui.saved = true;
    },
  };
  return { tui, terminal, models };
}

describe.each(["claude", "codex"] as const)("%s", (provider) => {
  it("lists all rows, and closes the menu", () => {
    const { tui, terminal, models } = fakeTui(provider);
    expect(listModels(terminal).map(({ name }) => name)).toEqual(models);
    expect(tui).toMatchObject({ view: "box", set: null, saved: false });
  });
  it.each(provider === "claude"
    ? [["Opus 5.6", "max", "Opus 5.6 Max"], ["Haiku 5.5", "low", "Haiku 5.5 Low"], ["Sonnet 5.6", "xhigh", "Sonnet 5.6 xHigh"]]
    : [["GPT-10 Luna", "xhigh", "GPT-10 Luna Extra high"], ["GPT-1 Luna", "low", "GPT-1 Luna Low"], ["GPT-3 Luna", "medium", "GPT-3 Luna Medium"]],
  )("%s %s is for this session only", (model, effort, set) => {
    const { tui, terminal } = fakeTui(provider);
    chooseModel(terminal, model, effort);
    expect(tui).toMatchObject({ view: "box", set, saved: false });
    expect(tui.keys.at(-1)).toBe("s");
  });
  it("a model that is gone: closes the menu and says it", () => {
    const { tui, terminal } = fakeTui(provider);
    expect(() => chooseModel(terminal, "Old 1", "low")).toThrow(expect.objectContaining({ code: ErrCode.CONFLICT, message: "the menu does not offer Old 1" }));
    expect(tui).toMatchObject({ view: "box", set: null, saved: false });
    if (provider === "claude") expect(tui.keys).toEqual(["Escape"]); // Down would go to "More models".
  });
  it("gives no key to a screen that it does not know", () => {
    const { tui, terminal, models } = fakeTui(provider, { breaksAt: 1 });
    expect(() => chooseModel(terminal, models[0]!, "low")).toThrow(CONFLICT);
    expect(tui).toMatchObject({ view: "broken", set: null });
    expect(tui.keys).toHaveLength(1);
  });
  it("an unknown effort opens nothing", () => {
    const { tui, terminal, models } = fakeTui(provider);
    expect(() => chooseModel(terminal, models[0]!, "ultra")).toThrow(expect.objectContaining({ code: ErrCode.USAGE }));
    expect(tui.view).toBe("box");
  });
});

it("an effort above the top of the model closes the menu, and says it", () => {
  const { tui, terminal } = fakeTui("claude", { top: 2 });
  expect(() => chooseModel(terminal, "Sonnet 5.6", "max")).toThrow("the menu does not go to the effort max");
  expect(tui).toMatchObject({ view: "box", set: null, saved: false });
});

it("a model of Codex with one effort gets no Enter: that would save it for all sessions", () => {
  const { tui, terminal } = fakeTui("codex", { single: true });
  expect(() => chooseModel(terminal, "GPT-3 Luna", "high")).toThrow("could save it for all new sessions");
  expect(tui).toMatchObject({ view: "box", set: null, saved: false, keys: ["Escape"] });
});

it("the efforts of another model get no choice", () => {
  const { tui, terminal } = fakeTui("codex", { efforts: "GPT-9 Other" });
  expect(() => chooseModel(terminal, "GPT-3 Luna", "high")).toThrow("the menu shows the efforts of GPT-9 Other");
  expect(tui).toMatchObject({ view: "box", set: null, saved: false });
});

it("Codex has no `s` for what the session has: the menu closes", () => {
  const { tui, terminal } = fakeTui("codex", { current: "High" });
  chooseModel(terminal, "GPT-3 Luna", "high");
  expect(tui).toMatchObject({ view: "box", saved: false, keys: ["Enter", "Down", "Escape", "Escape"] });
});

it("answers the question for the chosen model only", () => {
  const same = fakeTui("claude", { asks: "Opus 5.6" });
  chooseModel(same.terminal, "Opus 5.6", "medium");
  expect(same.tui).toMatchObject({ view: "box", set: "Opus 5.6 Medium" });
  const other = fakeTui("claude", { asks: "Haiku 5.5" });
  expect(() => chooseModel(other.terminal, "Opus 5.6", "medium")).toThrow(CONFLICT);
  expect(other.tui).toMatchObject({ view: "switch", set: null });
  expect(other.tui.keys.at(-1)).toBe("s");
});
