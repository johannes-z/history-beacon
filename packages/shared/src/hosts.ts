/** Splits a list into runs of consecutive items with the same host (paths ignored). */
export function hostRuns<T extends { host: string }>(items: readonly T[]): T[][] {
  const runs: T[][] = [];
  for (const item of items) {
    const last = runs.at(-1);
    if (last?.[0]?.host === item.host) last.push(item);
    else runs.push([item]);
  }
  return runs;
}
