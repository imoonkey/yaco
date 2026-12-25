/** A few at a time: each one can hold a file open. Between two batches the loop is free for others. */
export async function inBatches<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    if (i > 0) await new Promise((resolve) => { setImmediate(resolve); });
    results.push(...await Promise.all(items.slice(i, i + size).map(run)));
  }
  return results;
}
