import { describe, expect, test } from "bun:test";
import { createLiveQueryCollection, queryOnce } from "@tanstack/db";
import { FakeEvent, installChrome } from "../../testing/fakes.ts";
import {
  createHistoryCollection,
  entriesQuery,
  rangeBounds,
  topHostsQuery,
  type Filters,
} from "./history.ts";

const NOW = new Date(2026, 11, 8, 12).getTime();
const HOUR = 3_600_000;
const NO_FILTERS: Filters = { text: "", host: null, range: null };

type Item = { url: string; title: string; lastVisitTime: number };

/** chrome.history.search for an empty text: newest first, endTime exclusive, at most maxResults. */
function installHistory(items: Item[]) {
  const rows = items
    .map((item, i) => ({ id: String(i), ...item }))
    .toSorted((a, b) => b.lastVisitTime - a.lastVisitTime);
  const calls: number[] = [];
  const onVisited = new FakeEvent<[chrome.history.HistoryItem]>();
  const onVisitRemoved = new FakeEvent<[chrome.history.RemovedResult]>();
  installChrome({
    runtime: { getURL: (path: string) => `chrome-extension://ext/${path}` },
    history: {
      search: async (q: { endTime?: number; maxResults: number }) => {
        calls.push(q.maxResults);
        return rows.filter((r) => r.lastVisitTime < (q.endTime ?? Infinity)).slice(0, q.maxResults);
      },
      onVisited,
      onVisitRemoved,
    },
  });
  return { calls, onVisited, onVisitRemoved };
}

const page = (url: string, hoursAgo: number, title = `Page ${url}`): Item => ({
  url,
  title,
  lastVisitTime: NOW - hoursAgo * HOUR,
});

async function entries(filters: Partial<Filters>, limit = 100) {
  const { collection: history } = createHistoryCollection();
  const rows = await queryOnce((q) =>
    entriesQuery(q, history, { ...NO_FILTERS, ...filters }, NOW, limit),
  );
  return rows.map((e) => e.url);
}

describe("entriesQuery", () => {
  test("reads the whole history past the first batch, newest first, without the extension's own pages", async () => {
    const items = Array.from({ length: 2500 }, (_, i) => page(`https://a.test/${i}`, i / 100));
    items.push(page("chrome-extension://ext/history.html", 0));
    const { calls } = installHistory(items);
    const urls = await entries({}, 3000);
    expect(urls).toHaveLength(2500);
    expect(urls.slice(0, 2)).toEqual(["https://a.test/0", "https://a.test/1"]);
    expect(calls).toHaveLength(3);
  });

  test("a word matches inside a word, ignoring case and diacritics; every word must match", async () => {
    installHistory([
      page("https://github.com/oven-sh/bun", 1, "oven-sh/bun"),
      page("https://cafe.test/", 2, "Café Central"),
      page("https://news.test/", 3, "News"),
    ]);
    expect(await entries({ text: "hub" })).toEqual(["https://github.com/oven-sh/bun"]);
    expect(await entries({ text: "CAFE central" })).toEqual(["https://cafe.test/"]);
    expect(await entries({ text: '"bun" deno' })).toEqual([]);
    expect(await entries({ text: "  " })).toHaveLength(3);
  });

  test("the host and range filters narrow the list", async () => {
    installHistory([
      page("https://a.test/today", 1),
      page("https://b.test/today", 2),
      page("https://a.test/yesterday", 20),
      page("https://a.test/last-week", 24 * 5),
      page("https://a.test/last-month", 24 * 20),
    ]);
    expect(await entries({ host: "a.test", range: "today" })).toEqual(["https://a.test/today"]);
    expect(await entries({ range: "yesterday" })).toEqual(["https://a.test/yesterday"]);
    expect(await entries({ host: "a.test", range: "week" })).toEqual([
      "https://a.test/today",
      "https://a.test/yesterday",
      "https://a.test/last-week",
    ]);
    expect(await entries({ range: "month" })).toHaveLength(5);
  });

  test("the limit returns the newest pages only", async () => {
    installHistory([
      page("https://a.test/1", 1),
      page("https://a.test/2", 2),
      page("https://a.test/3", 3),
    ]);
    expect(await entries({}, 2)).toEqual(["https://a.test/1", "https://a.test/2"]);
  });
});

describe("topHostsQuery", () => {
  test("counts pages per host for the text and range, ignoring the host filter", async () => {
    installHistory([
      page("https://a.test/1", 1),
      page("https://a.test/2", 2),
      page("https://b.test/1", 3),
      page("https://c.test/1", 4),
      page("https://c.test/2", 5),
      page("https://c.test/3", 6),
      page("https://c.test/old", 24 * 3),
    ]);
    const { collection: history } = createHistoryCollection();
    const top = await queryOnce((q) =>
      topHostsQuery(q, history, { text: "", host: "b.test", range: "today" }, NOW, 2),
    );
    expect(top.map(({ host, pages }) => ({ host, pages }))).toEqual([
      { host: "c.test", pages: 3 },
      { host: "a.test", pages: 2 },
    ]);
  });
});

describe("createHistoryCollection", () => {
  test("holds visits back until shown, and follows removals while subscribed", async () => {
    const { onVisited, onVisitRemoved } = installHistory([
      page("https://a.test/", 2),
      page("https://b.test/", 1),
    ]);
    const { collection: history, held } = createHistoryCollection();
    let changes = 0;
    held.subscribe(() => changes++);
    const live = createLiveQueryCollection({
      query: (q) => entriesQuery(q, history, NO_FILTERS, NOW, 10),
      startSync: true,
    });
    await live.preload();
    const urls = () => live.toArray.map((e) => e.url);
    expect(urls()).toEqual(["https://b.test/", "https://a.test/"]);

    onVisited.fire({ id: "0", url: "https://a.test/", title: "A", lastVisitTime: NOW });
    onVisited.fire({ id: "9", url: "https://c.test/", title: "C", lastVisitTime: NOW - 1 });
    // A stale visit doesn't move a page back.
    onVisited.fire({ id: "0", url: "https://a.test/", title: "A", lastVisitTime: NOW - 5 * HOUR });
    await Bun.sleep(0);
    expect(urls()).toEqual(["https://b.test/", "https://a.test/"]);
    expect(held.count()).toBe(2);
    expect(changes).toBe(2);

    held.show();
    await Bun.sleep(0);
    expect(urls()).toEqual(["https://a.test/", "https://c.test/", "https://b.test/"]);
    expect(held.count()).toBe(0);

    onVisited.fire({ id: "8", url: "https://d.test/", title: "D", lastVisitTime: NOW });
    onVisitRemoved.fire({ allHistory: false, urls: ["https://c.test/", "https://d.test/"] });
    await Bun.sleep(0);
    expect(urls()).toEqual(["https://a.test/", "https://b.test/"]);
    expect(held.count()).toBe(0);

    onVisitRemoved.fire({ allHistory: true, urls: [] });
    await Bun.sleep(0);
    expect(urls()).toEqual([]);

    await live.cleanup();
    await history.cleanup();
    expect(onVisited.listeners).toHaveLength(0);
  });

  test("a failed read fails the collection", async () => {
    installChrome({
      runtime: { getURL: (path: string) => `chrome-extension://ext/${path}` },
      history: {
        search: async () => {
          throw new Error("history unavailable");
        },
        onVisited: new FakeEvent(),
        onVisitRemoved: new FakeEvent(),
      },
    });
    await expect(createHistoryCollection().collection.preload()).rejects.toThrow(
      "history unavailable",
    );
  });
});

describe("rangeBounds", () => {
  test("ranges start at local midnight; yesterday ends where today starts", () => {
    const midnight = new Date(2026, 11, 8).getTime();
    expect(rangeBounds("today", NOW)).toEqual({ from: midnight });
    expect(rangeBounds("yesterday", NOW)).toEqual({
      from: new Date(2026, 11, 7).getTime(),
      to: midnight,
    });
    expect(rangeBounds("week", NOW)).toEqual({ from: new Date(2026, 11, 2).getTime() });
    expect(rangeBounds("month", NOW)).toEqual({ from: new Date(2026, 10, 9).getTime() });
  });
});
