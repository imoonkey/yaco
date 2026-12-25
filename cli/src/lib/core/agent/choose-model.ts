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
  press(key: "Up" | "Down" | "Left" | "Right" | "s" | "Enter" | "Escape"): void;
}

type Key = Parameters<MenuTerminal["press"]>[0];
type ListMenu = Extract<ModelMenu, { rows: MenuRow[] }>;

const MENU_MS = 5000;
const POLL_MS = 60;
const MOST_KEYS = 60;

const conflict = (text: string) => new CliError(ErrCode.CONFLICT, text);

/** A repaint can show a half menu, so only a time without a known and new one is an end. */
function nextMenu(terminal: MenuTerminal, before: ModelMenu): ModelMenu {
  const old = JSON.stringify(before);
  for (const start = Date.now(); Date.now() - start < MENU_MS; sleepSync(POLL_MS)) {
    const menu = readModelMenu(terminal.look(), terminal.provider);
    if (menu && JSON.stringify(menu) !== old) return menu;
  }
  throw conflict("the terminal does not show the known model menu; look there");
}

function press(terminal: MenuTerminal, menu: ModelMenu, key: Key): ModelMenu {
  terminal.press(key);
  return nextMenu(terminal, menu);
}

function openMenu(terminal: MenuTerminal): ModelMenu {
  terminal.open();
  return nextMenu(terminal, { kind: "box" });
}

function assertKind<K extends ModelMenu["kind"]>(menu: ModelMenu, kind: K): asserts menu is Extract<ModelMenu, { kind: K }> {
  if (menu.kind !== kind) throw conflict("the terminal shows another step than the model menu has; look there");
}

function close(terminal: MenuTerminal, from: ModelMenu): void {
  for (let menu = from; menu.kind !== "box";) menu = press(terminal, menu, "Escape");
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
    const next = press(terminal, menu, row !== -1 && row < menu.at ? "Up" : "Down");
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
    const next = press(terminal, menu, order.indexOf(effort) > at ? "Right" : "Left");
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
    menu = press(terminal, menu, "Down");
  }
  close(terminal, menu);
  return [...rows].sort(([a], [b]) => a - b).map(([, row]) => row);
}

export function chooseModel(terminal: MenuTerminal, model: string, effort: string): void {
  if (!effortsOf(terminal.provider).includes(effort)) throw new CliError(ErrCode.USAGE, `the effort is one of ${effortsOf(terminal.provider).join(", ")}`);
  let menu = openMenu(terminal);
  assertKind(menu, "models");
  menu = walkTo(terminal, menu, ({ name }) => name === model, model);
  if (menu.effort !== null) menu = adjustEffort(terminal, menu, effort);
  if (terminal.provider === "codex") {
    menu = press(terminal, menu, "Enter"); // It opens the efforts.
    assertKind(menu, "efforts");
    if (menu.model !== model) refuse(terminal, menu, `the menu shows the efforts of ${menu.model}`);
    menu = walkTo(terminal, menu, ({ name }) => effortId(name) === effort, `the effort ${effort}`);
    if (menu.isCurrent) return close(terminal, menu);
  }
  menu = press(terminal, menu, "s");
  if (menu.kind === "switch" && menu.model === model) menu = press(terminal, menu, "Enter");
  assertKind(menu, "box");
}
