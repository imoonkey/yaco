/** Works the menu of `/model` with arrows and `s`, which keeps a choice in this session: a digit
 * and Enter make it the default of all new ones. Each key follows a new look at a known menu.
 * -> See: `doc/main/cli/providers.md#model-and-effort` */

import { CliError, ErrCode } from "../errors.ts";
import { sleepSync } from "../sleep.ts";
import { effortId, effortsOf, readModelMenu, type MenuRow, type ModelChoice, type ModelMenu } from "./providers/model-menu.ts";

export interface MenuTerminal {
  provider: string;
  /** Throws when the session does not wait for its user any more. */
  look(): string;
  /** Types `/model` into the empty input box. */
  open(): void;
  /** False when Enter on a model would save it at once, as Codex does with one that has a single effort. */
  opensEfforts(model: string): boolean;
  press(key: "Up" | "Down" | "Left" | "Right" | "s" | "Enter" | "Escape"): void;
}

type Key = Parameters<MenuTerminal["press"]>[0];
type ListMenu = Extract<ModelMenu, { rows: MenuRow[] }>;

const MENU_MS = 5000;
const POLL_MS = 60;
const MOST_KEYS = 60;

const conflict = (text: string) => new CliError(ErrCode.CONFLICT, text);
const unknown = () => conflict("the terminal does not show the known model menu; look there");

/** A repaint can show a half menu, so only a time without a known and new one is an end. Null: the
 * menu before is still there. */
function nextMenu(terminal: MenuTerminal, before: ModelMenu): ModelMenu | null {
  const old = JSON.stringify(before);
  let isSame = false;
  for (const start = Date.now(); Date.now() - start < MENU_MS; sleepSync(POLL_MS)) {
    const menu = readModelMenu(terminal.look(), terminal.provider);
    isSame = JSON.stringify(menu) === old;
    if (menu && !isSame) return menu;
  }
  if (isSame && before.kind !== "box") return null;
  throw unknown();
}

function press(terminal: MenuTerminal, menu: ModelMenu, key: Key, wanted: string): ModelMenu {
  terminal.press(key);
  return nextMenu(terminal, menu) ?? refuse(terminal, menu, `the menu does not go to ${wanted}`);
}

function openMenu(terminal: MenuTerminal): ModelMenu {
  terminal.open();
  return nextMenu(terminal, { kind: "box" })!;
}

function assertKind<K extends ModelMenu["kind"]>(menu: ModelMenu, kind: K): asserts menu is Extract<ModelMenu, { kind: K }> {
  if (menu.kind !== kind) throw conflict("the terminal shows another step than the model menu has; look there");
}

function close(terminal: MenuTerminal, from: ModelMenu): void {
  for (let menu: ModelMenu | null = from; menu?.kind !== "box";) {
    if (menu === null) throw unknown();
    terminal.press("Escape");
    menu = nextMenu(terminal, menu);
  }
}

function refuse(terminal: MenuTerminal, menu: ModelMenu, text: string): never {
  close(terminal, menu);
  throw conflict(text);
}

/** Only Down reaches a row that is scrolled away: after the last row comes the first one. */
function walkTo<M extends ListMenu>(terminal: MenuTerminal, from: M, wanted: (row: MenuRow) => boolean, name: string): M {
  let menu = from;
  for (let keys = 0; keys < MOST_KEYS; keys++) {
    const row = menu.rows.findIndex(wanted);
    if (row === menu.at) return menu;
    const isAll = menu.rows[0]!.number === 1 && !menu.more;
    if (row === -1 && (isAll || (keys > 0 && menu.rows[menu.at]!.number === from.rows[from.at]!.number))) break;
    const next = press(terminal, menu, row !== -1 && row < menu.at ? "Up" : "Down", name);
    assertKind(next, from.kind);
    menu = next as M;
  }
  return refuse(terminal, menu, `the menu does not offer ${name}`);
}

function adjustEffort(terminal: MenuTerminal, from: Extract<ModelMenu, { kind: "models" }>, effort: string): ModelMenu {
  const order = effortsOf(terminal.provider);
  let menu = from;
  for (let keys = 0; menu.effort !== effort; keys++) {
    const at = order.indexOf(menu.effort ?? "");
    if (at === -1 || keys >= order.length) return refuse(terminal, menu, `the menu does not offer the effort ${effort}`);
    const next = press(terminal, menu, order.indexOf(effort) > at ? "Right" : "Left", `the effort ${effort}`);
    assertKind(next, "models");
    menu = next;
  }
  return menu;
}

export function listModels(terminal: MenuTerminal): ModelChoice[] {
  const rows = new Map<number, ModelChoice>();
  let menu = openMenu(terminal);
  for (let last = 0, keys = 0; ; keys++) {
    assertKind(menu, "models");
    for (const { number, name, detail } of menu.rows) rows.set(number, { name, detail });
    if (!menu.more) last = menu.rows.at(-1)!.number;
    if (last > 0 && rows.size >= last) break;
    if (keys >= MOST_KEYS) refuse(terminal, menu, "the model menu has no end");
    menu = press(terminal, menu, "Down", "its next row");
  }
  close(terminal, menu);
  return [...rows].sort(([a], [b]) => a - b).map(([, row]) => row);
}

/** The effort that the menu showed for the choice: null when the model has none. */
export function chooseModel(terminal: MenuTerminal, model: string, effort: string): string | null {
  if (!effortsOf(terminal.provider).includes(effort)) throw new CliError(ErrCode.USAGE, `the effort is one of ${effortsOf(terminal.provider).join(", ")}`);
  const opened = openMenu(terminal);
  assertKind(opened, "models");
  const row = walkTo(terminal, opened, ({ name }) => name === model, model);
  const chosen = row.effort === null && terminal.provider !== "codex" ? null : effort;
  let menu: ModelMenu = row.effort === null ? row : adjustEffort(terminal, row, effort);
  if (terminal.provider === "codex") {
    if (!terminal.opensEfforts(model)) refuse(terminal, menu, `an Enter on ${model} could save it for all new sessions; choose it in the terminal`);
    menu = press(terminal, menu, "Enter", "the efforts");
    assertKind(menu, "efforts");
    if (menu.model !== model) refuse(terminal, menu, `the menu shows the efforts of ${menu.model}`);
    menu = walkTo(terminal, menu, ({ name }) => effortId(name) === effort, `the effort ${effort}`);
    if (menu.isCurrent) {
      close(terminal, menu);
      return chosen;
    }
  }
  menu = press(terminal, menu, "s", "the choice");
  if (menu.kind === "switch" && menu.model === model) menu = press(terminal, menu, "Enter", "the choice");
  assertKind(menu, "box");
  return chosen;
}
