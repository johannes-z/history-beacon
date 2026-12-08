import { describe, expect, test } from "bun:test";
import { encodeCursor, type ListedVisit, type VisitDetail } from "@hb/shared/visits";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { visit } from "../../testing/fixtures.ts";
import {
  createStaleRefresher,
  patchIcons,
  placeRows,
  removeVisits,
  type VisitPages,
} from "./cache.ts";

const TIME_DESC = { dir: "desc", group: "none" } as const;

const at = (id: number, startedAt: number) => visit({ id, startedAt });
const pages = (...ps: { items: ListedVisit[]; nextCursor: string | null }[]): VisitPages => ({
  pages: ps,
  pageParams: ps.map((_, i) => (i === 0 ? "" : `p${i}`)),
});
const ids = (data: VisitPages) => data.pages.map((p) => p.items.map((v) => v.id));

describe("placeRows", () => {
  test("a new visit goes to its place in a fully loaded list", () => {
    const data = pages({ items: [at(3, 300), at(1, 100)], nextCursor: null });
    expect(ids(placeRows(data, [at(2, 200), at(4, 400)], [], TIME_DESC))).toEqual([[4, 3, 2, 1]]);
  });

  test("a row after the last loaded one is left to the next page", () => {
    const data = pages(
      { items: [at(5, 500), at(4, 400)], nextCursor: "c1" },
      { items: [at(3, 300)], nextCursor: encodeCursor([300, 3]) },
    );
    expect(ids(placeRows(data, [at(1, 100)], [], TIME_DESC))).toEqual([[5, 4], [3]]);
    // The row the cursor points at stays loaded when it changes in place.
    const renamed = { ...at(3, 300), title: "Renamed" };
    const placed = placeRows(data, [renamed], [], TIME_DESC);
    expect(ids(placed)).toEqual([[5, 4], [3]]);
    expect(placed.pages[1]?.items[0]?.title).toBe("Renamed");
  });

  test("a changed row moves, and dropped ids leave the list", () => {
    const active = (id: number, ms: number) => ({
      ...visit({ id, activeMs: ms }),
      order: [ms, id],
    });
    const data = pages({
      items: [active(1, 900), active(2, 500), active(3, 100)],
      nextCursor: null,
    });
    expect(ids(placeRows(data, [active(3, 1000)], [2], TIME_DESC))).toEqual([[3, 1]]);
  });

  test("a grouped list orders by group ascending, then by the sort", () => {
    const row = (id: number, domain: string, t: number) => ({
      ...visit({ id, domain, startedAt: t }),
      order: [domain, t, id],
    });
    const data = pages({ items: [row(1, "a.com", 100), row(2, "c.com", 300)], nextCursor: null });
    const order = { dir: "desc", group: "domain" } as const;
    expect(ids(placeRows(data, [row(3, "b.com", 50), row(4, "a.com", 200)], [], order))).toEqual([
      [4, 1, 3, 2],
    ]);
  });
});

describe("cache patches", () => {
  const detail = (id: number): VisitDetail => ({
    visit: visit({ id }),
    openerVisitId: null,
    titles: [],
    intervals: [],
  });

  test("removed visits leave every list, and their open detail shows them as gone", () => {
    const qc = new QueryClient();
    qc.setQueryData(["visits", "a"], pages({ items: [at(2, 200), at(1, 100)], nextCursor: null }));
    qc.setQueryData(["visits", "b"], pages({ items: [at(1, 100)], nextCursor: null }));
    qc.setQueryData(["visit", 1], detail(1));
    qc.setQueryData(["visit", 2], detail(2));
    removeVisits(qc, [1]);
    expect(ids(qc.getQueryData<VisitPages>(["visits", "a"]) ?? pages())).toEqual([[2]]);
    expect(ids(qc.getQueryData<VisitPages>(["visits", "b"]) ?? pages())).toEqual([[]]);
    expect(qc.getQueryData(["visit", 1])).toBeNull();
    expect(qc.getQueryData<VisitDetail>(["visit", 2])?.visit.id).toBe(2);
  });

  test("a host's new icon replaces the old one in lists and details", () => {
    const qc = new QueryClient();
    const other = visit({ id: 2, host: "b.com" });
    qc.setQueryData(["visits", "a"], pages({ items: [at(1, 100), other], nextCursor: null }));
    qc.setQueryData(["visit", 1], detail(1));
    patchIcons(qc, [{ host: "github.com", faviconUrl: "https://github.com/favicon.ico" }]);
    const items = qc.getQueryData<VisitPages>(["visits", "a"])?.pages[0]?.items;
    expect(items?.map((v) => v.faviconUrl)).toEqual(["https://github.com/favicon.ico", null]);
    expect(qc.getQueryData<VisitDetail>(["visit", 1])?.visit.faviconUrl).toBe(
      "https://github.com/favicon.ico",
    );
  });
});

describe("stale refresher", () => {
  const WINDOW_MS = 60;

  function page() {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const show = (hidden: boolean) => {
      doc.hidden = hidden;
      doc.dispatchEvent(new Event("visibilitychange"));
    };
    return { doc, show };
  }

  function watched(qc: QueryClient, queryKey: string[]) {
    const counter = { fetches: 0 };
    const observer = new QueryObserver(qc, {
      queryKey,
      queryFn: async () => ++counter.fetches,
      staleTime: Infinity,
    });
    return { counter, unsubscribe: observer.subscribe(() => undefined) };
  }

  test("marks aggregates stale without loading those not on screen", () => {
    const qc = new QueryClient();
    for (const key of [["stats", "summary"], ["timeline", "x"], ["visits", "a"], ["preferences"]])
      qc.setQueryData(key, 1);
    const refresher = createStaleRefresher(qc, { windowMs: WINDOW_MS, doc: page().doc });
    refresher.add(["visits"]);
    const stale = qc
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.isInvalidated)
      .map((q) => q.queryKey[0]);
    expect(stale.sort()).toEqual(["stats", "timeline"]);
    expect(qc.isFetching()).toBe(0);
    refresher.dispose();
  });

  test("refreshes a view on screen at most once per window", async () => {
    const qc = new QueryClient();
    const { counter, unsubscribe } = watched(qc, ["stats", "summary"]);
    const refresher = createStaleRefresher(qc, { windowMs: WINDOW_MS, doc: page().doc });
    try {
      await Bun.sleep(5);
      expect(counter.fetches).toBe(1);
      refresher.add(["activity"]);
      await Bun.sleep(5);
      expect(counter.fetches).toBe(2);
      for (let i = 0; i < 5; i++) refresher.add(["visits"]);
      await Bun.sleep(5);
      expect(counter.fetches).toBe(2);
      await Bun.sleep(WINDOW_MS);
      expect(counter.fetches).toBe(3);
    } finally {
      refresher.dispose();
      unsubscribe();
    }
  });

  test("waits while the page is hidden and refreshes when it is shown again", async () => {
    const qc = new QueryClient();
    const { counter, unsubscribe } = watched(qc, ["stats", "summary"]);
    const { doc, show } = page();
    const refresher = createStaleRefresher(qc, { windowMs: WINDOW_MS, doc });
    try {
      await Bun.sleep(5);
      show(true);
      refresher.add(["visits"]);
      await Bun.sleep(WINDOW_MS + 10);
      expect(counter.fetches).toBe(1);
      show(false);
      await Bun.sleep(5);
      expect(counter.fetches).toBe(2);
    } finally {
      refresher.dispose();
      unsubscribe();
    }
  });
});
