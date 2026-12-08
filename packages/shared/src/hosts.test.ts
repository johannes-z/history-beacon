import { describe, expect, test } from "bun:test";
import { hostRuns } from "./hosts.ts";

const at = (id: number, host: string) => ({ id, host });
const ids = (runs: { id: number }[][]) => runs.map((r) => r.map((i) => i.id));

describe("hostRuns", () => {
  test("consecutive items of one host form a run; a returning host starts a new one", () => {
    const runs = hostRuns([
      at(1, "github.com"),
      at(2, "github.com"),
      at(3, "bun.sh"),
      at(4, "github.com"),
    ]);
    expect(ids(runs)).toEqual([[1, 2], [3], [4]]);
  });

  test("subdomains are different hosts", () => {
    expect(ids(hostRuns([at(1, "github.com"), at(2, "docs.github.com")]))).toEqual([[1], [2]]);
  });

  test("no items, no runs", () => {
    expect(hostRuns([])).toEqual([]);
  });
});
