/** Blocks the thread, for loops that must not yield: in a hook that waits, a newer event would
 * write before the second read that must find it. Never in an exported module, because it would
 * stop the server. */

const PARK = new Int32Array(new SharedArrayBuffer(4));

/** `Atomics.wait` would wait for ever with `Infinity`. */
export function sleepSync(ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0) return;
  Atomics.wait(PARK, 0, 0, ms);
}
