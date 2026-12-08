import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { QueryClient } = await import("@tanstack/react-query");
const { FakeWebSocket, installFakeWebSocket } = await import("../../testing/webSocket.ts");
const { visit } = await import("../../testing/fixtures.ts");
const { createLive } = await import("./live.ts");

const SPEC = {
  q: "",
  tz: "UTC",
  sort: "time",
  dir: "desc",
  group: "none",
} as const;
const LIST_KEY = ["visits", { q: "", tz: "UTC" }, { sort: "time", dir: "desc", group: "none" }];

let restore: () => void;
beforeEach(() => {
  restore = installFakeWebSocket();
});
afterEach(() => restore());

const sentWatches = (socket: InstanceType<typeof FakeWebSocket> | undefined) =>
  (socket?.sent ?? []).map((s): unknown => JSON.parse(s));

describe("live channel", () => {
  test("tells the server what the views show, and again after a reconnect", async () => {
    const live = createLive(new QueryClient());
    const disconnect = live.connect();
    try {
      const releaseList = live.watchList(LIST_KEY, SPEC);
      const first = FakeWebSocket.instances[0];
      first?.accept();
      const releaseVisit = live.watchVisit(7);
      releaseList();
      expect(sentWatches(first)).toEqual([
        {
          type: "watch",
          lists: [{ id: JSON.stringify(LIST_KEY), ...SPEC }],
          visitId: null,
          tabs: false,
        },
        {
          type: "watch",
          lists: [{ id: JSON.stringify(LIST_KEY), ...SPEC }],
          visitId: 7,
          tabs: false,
        },
        { type: "watch", lists: [], visitId: 7, tabs: false },
      ]);

      first?.close(1006);
      expect(live.status()).toBe("down");
      await Bun.sleep(1100);
      const second = FakeWebSocket.instances[1];
      second?.accept();
      expect(live.status()).toBe("open");
      expect(sentWatches(second)).toEqual([{ type: "watch", lists: [], visitId: 7, tabs: false }]);
      releaseVisit();
    } finally {
      disconnect();
    }
  });

  test("applies pushed rows to the watched list, and reloads pushed data after a reconnect", async () => {
    const qc = new QueryClient();
    qc.setQueryData(LIST_KEY, {
      pages: [{ items: [visit({ id: 1, startedAt: 100 })], nextCursor: null }],
      pageParams: [""],
    });
    qc.setQueryData(["stats", "summary"], 1);
    const live = createLive(qc);
    const disconnect = live.connect();
    try {
      live.watchList(LIST_KEY, SPEC);
      const first = FakeWebSocket.instances[0];
      first?.accept();
      first?.receive({
        type: "rows",
        list: JSON.stringify(LIST_KEY),
        upserted: [visit({ id: 2, startedAt: 200 })],
        dropped: [],
      });
      first?.receive({ type: "stale", kinds: ["visits"] });
      const ids = (key: unknown[]) =>
        qc
          .getQueryData<{ pages: { items: { id: number }[] }[] }>(key)
          ?.pages.flatMap((p) => p.items.map((v) => v.id));
      expect(ids(LIST_KEY)).toEqual([2, 1]);
      expect(qc.getQueryState(LIST_KEY)?.isInvalidated).toBe(false);
      expect(qc.getQueryState(["stats", "summary"])?.isInvalidated).toBe(true);

      first?.close(1006);
      await Bun.sleep(1100);
      FakeWebSocket.instances[1]?.accept();
      expect(qc.getQueryState(LIST_KEY)?.isInvalidated).toBe(true);
    } finally {
      disconnect();
    }
  });
});
