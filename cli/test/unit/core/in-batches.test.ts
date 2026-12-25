import { expect, it } from "vitest";
import { inBatches } from "../../../src/lib/core/in-batches.ts";

it("runs a few at a time, keeps the order, and lets others run between two batches", async () => {
  let running = 0;
  let most = 0;
  let turns = 0;
  let isDone = false;
  const count = (): void => { turns++; if (!isDone) setImmediate(count); };
  setImmediate(count);
  const results = await inBatches([1, 2, 3, 4, 5], 2, async (n) => {
    most = Math.max(most, ++running);
    await Promise.resolve();
    running--;
    return n * 10;
  });
  isDone = true;
  expect(results).toEqual([10, 20, 30, 40, 50]);
  expect(most).toBe(2);
  expect(turns).toBeGreaterThanOrEqual(2);
});
