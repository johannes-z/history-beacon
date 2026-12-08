import { beforeEach, describe, expect, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import type { TelemetryEvent } from "@hb/shared/telemetry";
import { initialState } from "../background/tracker.ts";
import { resetDb } from "../testing/fakes.ts";
import {
  appendFixture,
  applyResults,
  clearFixtures,
  commit,
  countByStatus,
  deleteFailed,
  expireOld,
  failedItems,
  fixtures,
  getMeta,
  loadState,
  pendingBatch,
  retryFailed,
  setMeta,
} from "./db.ts";

const T0 = Date.UTC(2026, 5, 1, 8, 0);
const HOUR = 3_600_000;

const gap = (id: string): TelemetryEvent => ({
  type: "gap",
  eventId: id,
  start: T0,
  end: T0 + 1000,
  cause: "sleep",
});

beforeEach(resetDb);

describe("state and queue", () => {
  test("a commit stores the new state and appends its events in order", async () => {
    const state = initialState(T0, "2026-06-01");
    await commit(state, [gap("e1"), gap("e2")], T0);
    await commit({ ...state, lastAliveAt: T0 + 5 }, [gap("e3")], T0 + 5);
    expect(await loadState()).toMatchObject({ lastAliveAt: T0 + 5 });
    const batch = await pendingBatch(10);
    expect(batch.map((i) => i.eventId)).toEqual(["e1", "e2", "e3"]);
    expect(batch[0]).toMatchObject({
      type: "gap",
      payload: gap("e1"),
      createdAt: T0,
      status: "pending",
      attempts: 0,
      lastError: null,
    });
    expect(batch.map((i) => i.seq)).toEqual([...batch.map((i) => i.seq)].sort((a, b) => a - b));
  });

  test("a commit whose events can't be stored leaves the previous state in place", async () => {
    await commit(initialState(T0, "2026-06-01"), [], T0);
    const poisoned = { ...gap("bad"), hook: () => undefined };
    const next = { ...initialState(T0, "2026-06-01"), lastAliveAt: T0 + 99 };
    await expect(commit(next, [gap("ok"), poisoned], T0)).rejects.toThrow();
    // Let a transaction that wasn't aborted auto-commit before checking.
    await Bun.sleep(10);
    expect(await loadState()).toMatchObject({ lastAliveAt: T0 });
    expect(await countByStatus("pending")).toBe(0);
  });

  test("no state is read before the first commit; events-only commits keep the state", async () => {
    expect(await loadState()).toBeNull();
    await commit(initialState(T0, "2026-06-01"), [], T0);
    await commit(null, [gap("e1")], T0);
    expect(await loadState()).not.toBeNull();
    expect(await countByStatus("pending")).toBe(1);
  });

  test("batches respect the limit and keep queue order", async () => {
    await commit(null, ["a", "b", "c", "d", "e"].map(gap), T0);
    expect((await pendingBatch(2)).map((i) => i.eventId)).toEqual(["a", "b"]);
  });
});

describe("delivery results", () => {
  test("accepted and duplicate are removed, rejected becomes failed with its code", async () => {
    await commit(null, ["a", "b", "c", "d"].map(gap), T0);
    const items = await pendingBatch(10);
    await applyResults(
      items,
      [
        { eventId: "a", status: "accepted" },
        { eventId: "b", status: "duplicate" },
        { eventId: "c", status: "rejected", code: "invalid_event" },
      ],
      T0,
      HOUR,
    );
    expect((await pendingBatch(10)).map((i) => i.eventId)).toEqual(["d"]);
    expect(await failedItems()).toMatchObject([
      { eventId: "c", status: "failed", attempts: 1, lastError: "invalid_event" },
    ]);
  });

  test("deferred events are retried and become failed once older than the deferral limit", async () => {
    await commit(null, [gap("a")], T0);
    const defer = async (now: number) =>
      applyResults(
        await pendingBatch(10),
        [{ eventId: "a", status: "deferred", code: "missing_visit" }],
        now,
        HOUR,
      );
    await defer(T0);
    await defer(T0 + HOUR);
    expect(await pendingBatch(10)).toMatchObject([
      { eventId: "a", attempts: 2, firstDeferredAt: T0, lastError: "missing_visit" },
    ]);
    await defer(T0 + HOUR + 1);
    expect(await countByStatus("pending")).toBe(0);
    expect(await failedItems()).toMatchObject([{ eventId: "a", attempts: 3 }]);
  });
});

describe("bounds and failed events", () => {
  test("events older than the retention move to failed; nothing is deleted", async () => {
    await commit(null, [gap("old1"), gap("old2")], T0);
    await commit(null, [gap("new")], T0 + 10 * HOUR);
    expect(await expireOld(5 * HOUR, T0 + 10 * HOUR)).toBe(2);
    expect((await failedItems()).map((i) => [i.eventId, i.lastError])).toEqual([
      ["old1", "expired"],
      ["old2", "expired"],
    ]);
    expect((await pendingBatch(10)).map((i) => i.eventId)).toEqual(["new"]);
  });

  test("retrying failed events puts them back in front of newer ones, in their original order", async () => {
    await commit(null, [gap("a"), gap("b")], T0);
    await applyResults(
      await pendingBatch(10),
      [
        { eventId: "a", status: "rejected", code: "x" },
        { eventId: "b", status: "deferred", code: "y" },
      ],
      T0,
      -1,
    );
    await commit(null, [gap("c")], T0 + 1);
    expect(await countByStatus("failed")).toBe(2);
    await retryFailed();
    const pending = await pendingBatch(10);
    expect(pending.map((i) => i.eventId)).toEqual(["a", "b", "c"]);
    expect(pending.every((i) => i.firstDeferredAt === null)).toBe(true);
  });

  test("deleting failed events keeps pending ones", async () => {
    await commit(null, [gap("a"), gap("b")], T0);
    await expireOld(0, T0 + 1);
    await commit(null, [gap("c")], T0 + 1);
    await deleteFailed();
    expect(await countByStatus("failed")).toBe(0);
    expect((await pendingBatch(10)).map((i) => i.eventId)).toEqual(["c"]);
  });

  test("failed items can be read for export, limited in number", async () => {
    await commit(null, ["a", "b", "c"].map(gap), T0);
    await expireOld(0, T0 + 1);
    expect((await failedItems(2)).map((i) => i.payload)).toEqual([gap("a"), gap("b")]);
  });
});

describe("metadata", () => {
  test("values that don't match the expected schema read as absent", async () => {
    await setMeta("k", { n: 1 });
    expect(await getMeta("k", Type.Object({ n: Type.Number() }))).toEqual({ n: 1 });
    expect(await getMeta("k", Type.String())).toBeUndefined();
    expect(await getMeta("missing", Type.String())).toBeUndefined();
  });

  test("the fixture recorder keeps the newest 5000 inputs", async () => {
    await setMeta(
      "fixtures",
      Array.from({ length: 5000 }, (_, i) => ({ at: i, input: { kind: "heartbeat" } })),
    );
    await appendFixture({ at: 5000, input: { kind: "heartbeat" } });
    const list = await fixtures();
    expect(list.length).toBe(5000);
    expect([list[0]?.at, list.at(-1)?.at]).toEqual([1, 5000]);
    await clearFixtures();
    expect(await fixtures()).toEqual([]);
  });
});
