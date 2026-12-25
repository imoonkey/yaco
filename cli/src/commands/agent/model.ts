import { readFileSync } from "node:fs";
import { CliError, ErrCode } from "../../lib/core/errors.ts";
import { chooseModel, listModels, type MenuTerminal } from "../../lib/core/agent/choose-model.ts";
import { assertInputOpen, inputTarget, withSendLock, type InputTarget } from "../../lib/core/agent/guarded-input.ts";
import { validateName } from "../../lib/core/agent/model.ts";
import { closePopup } from "../../lib/core/agent/providers/input-box.ts";
import { effortsOf, type ModelChoice } from "../../lib/core/agent/providers/model-menu.ts";
import { readOpenPromptsSync } from "../../lib/core/agent/prompt-store.ts";
import { readState } from "../../lib/core/agent/session-state.ts";
import { captureScreen, sendKeys, sendRawKeys } from "../../lib/core/agent/tmux.ts";
import { modelsCacheFile } from "../../lib/core/paths/yaco-home.ts";
import { writePrivateJson } from "../../lib/core/replace-file.ts";

export interface ModelChoices {
  models: ModelChoice[];
  efforts: readonly string[];
}

const CACHE_MS = 24 * 60 * 60 * 1000;
/** The default of the account, which is another row too. */
const DEFAULT_ROW = "Default (recommended)";

function menuTerminal(target: InputTarget): MenuTerminal {
  const { handle, provider } = target;
  const assertIdle = () => {
    const state = readState(handle);
    if (state?.createdAt !== target.createdAt) throw new CliError(ErrCode.CONFLICT, "the session ended or was replaced");
    if (state.status !== "idle" || readOpenPromptsSync(handle, state.createdAt).open.length > 0) {
      throw new CliError(ErrCode.CONFLICT, "the session is not idle any more; look at its terminal");
    }
  };
  return {
    provider,
    look() {
      const screen = captureScreen(handle);
      assertIdle(); // After the look: the hook of a dialog can come before its first paint.
      return screen;
    },
    open() {
      const check = (typed: string, screen?: string) => { assertInputOpen(target, { accepts: ({ status }) => status === "idle", typed, screen }); };
      check("");
      sendKeys(handle, closePopup("/model", provider), (typed, _images, screen) => check(typed, screen));
    },
    press: (key) => sendRawKeys(handle, key),
  };
}

function readCache(provider: string): ModelChoice[] | null {
  try {
    const { at, models } = JSON.parse(readFileSync(modelsCacheFile(provider), "utf-8")) as { at: number; models: ModelChoice[] };
    return Date.now() - at < CACHE_MS && models.length > 0 ? models : null;
  } catch {
    return null; // The menu has them.
  }
}

/** The menu leaves a line in the chat of Claude, so its rows are kept for a day, for all sessions. */
export async function modelChoices(name: string): Promise<ModelChoices> {
  validateName(name);
  const target = inputTarget(name);
  const { provider } = target;
  const efforts = effortsOf(provider);
  if (efforts.length === 0) throw new CliError(ErrCode.USAGE, `the models of ${provider} are not known`);
  const read = () => {
    const models = listModels(menuTerminal(target)).filter((row) => row.name !== DEFAULT_ROW);
    writePrivateJson(modelsCacheFile(provider), { at: Date.now(), models });
    return models;
  };
  return { models: readCache(provider) ?? await withSendLock(name, "yaco agent model", () => readCache(provider) ?? read()), efforts };
}

/** For this session only: the default of new ones stays. */
export async function setModel(name: string, model: string, effort: string): Promise<void> {
  validateName(name);
  const target = inputTarget(name);
  await withSendLock(name, "yaco agent model", () => chooseModel(menuTerminal(target), model, effort));
}
