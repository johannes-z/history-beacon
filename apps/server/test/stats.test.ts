import { describe, expect, test } from "bun:test";
import { DEFAULT_PREFERENCES } from "@hb/shared/preferences";
import { buckets, offsetSegments } from "../src/stats/buckets.ts";
import { DAY, ev, setup, T0, type Client } from "./helpers.ts";

const HOUR = 3_600_000;
const D1 = T0 - 2 * DAY; // Saturday 2026-05-30 08:00 UTC
const D2 = T0 - DAY; // Sunday
const D3 = T0; // Monday
const TO = T0 + HOUR;

/**
 * Sat: a.com/1 (60 s active, ended after 120 s), a.com/2 (30 s active + 30 s idle).
 * Sun: b.org (120 s active), an imported d.io visit, a sleep gap.
 * Mon: a.com/1 again (60 s active), a synced c.net visit.
 */
async function seeded() {
  const env = setup();
  const { user, syncCode } = env.user();
  const key = await env.join(syncCode);
  await env.send(key, [
    ev.sessionStart("s1", D1),
    ev.visit("v1", D1, "https://a.com/1"),
    ev.interval(D1, D1 + 60_000, "active", "v1"),
    ev.end("v1", D1 + 120_000),
    ev.visit("v2", D1 + 600_000, "https://a.com/2"),
    ev.interval(D1 + 600_000, D1 + 630_000, "active", "v2"),
    ev.interval(D1 + 630_000, D1 + 660_000, "idle", "v2"),
    ev.visit("v3", D2, "https://b.org/"),
    ev.interval(D2, D2 + 120_000, "active", "v3"),
    ev.detached("i1", D2 + HOUR, "https://d.io/", "import"),
    ev.gap(D2 + 2 * HOUR, D2 + 3 * HOUR),
    ev.visit("v4", D3, "https://a.com/1"),
    ev.interval(D3, D3 + 60_000, "active", "v4"),
    ev.detached("y1", D3 + 300_000, "https://c.net/", "synced"),
  ]);
  const s = env.session(user.id);
  const profileId =
    env.db
      .query<{ id: number }, []>(
        "SELECT id FROM browser_profiles WHERE installation_id IS NOT NULL",
      )
      .get()?.id ?? 0;
  return { env, s, key, profileId, user };
}

async function get<T>(s: Client, path: string, params: Record<string, string | number> = {}) {
  const qs = new URLSearchParams(
    Object.entries(params).map(([k, v]): [string, string] => [k, String(v)]),
  );
  const res = await s.get(`/api/v1/stats/${path}?${qs}`);
  if (res.status !== 200) throw new Error(`${path} returned ${res.status}`);
  return (await res.json()) as T;
}

const ALL = { from: D1 - 1000, to: TO };

describe("stats", () => {
  test("summary", async () => {
    const { s } = await seeded();
    expect(await get(s, "summary", ALL)).toEqual({
      visits: 6,
      uniqueUrls: 5,
      uniqueDomains: 4,
      measuredVisits: 4,
      unmeasuredVisits: 2,
      activeMs: 270_000,
      foregroundMs: 300_000,
      openTabMs: 120_000,
      avgVisitActiveMs: 67_500,
      medianVisitActiveMs: 60_000,
      avgDailyActiveMs: 90_000,
      activeDays: 3,
      sessions: 3,
    });
  });

  test("summary clips intervals to the range and follows the search", async () => {
    const { s } = await seeded();
    const clipped = await get<{ visits: number; activeMs: number }>(s, "summary", {
      from: D1 + 30_000,
      to: TO,
    });
    expect(clipped).toMatchObject({ visits: 5, activeMs: 240_000 });
    const filtered = await get<Record<string, number>>(s, "summary", { ...ALL, q: "domain:a.com" });
    expect(filtered).toMatchObject({
      visits: 3,
      uniqueUrls: 2,
      activeMs: 150_000,
      foregroundMs: 180_000,
      sessions: 2,
    });
  });

  test("summary of an empty range and of another user", async () => {
    const { env, s } = await seeded();
    expect(await get(s, "summary", { from: T0 + 10 * HOUR, to: T0 + 11 * HOUR })).toMatchObject({
      visits: 0,
      activeMs: 0,
      openTabMs: null,
      avgVisitActiveMs: null,
      avgDailyActiveMs: null,
      sessions: 0,
    });
    const bob = env.session(env.user("bob").user.id);
    expect(await get(bob, "summary", { to: TO })).toMatchObject({ visits: 0, activeMs: 0 });
  });

  test("series by day in UTC and in Europe/Vienna", async () => {
    const { s } = await seeded();
    const day = await get<{ unit: string; items: unknown[] }>(s, "series", { from: D1, to: TO });
    expect(day).toEqual({
      unit: "day",
      items: [
        {
          key: "2026-05-30",
          start: Date.UTC(2026, 4, 30),
          end: Date.UTC(2026, 4, 31),
          visits: 2,
          activeMs: 90_000,
          foregroundMs: 120_000,
        },
        {
          key: "2026-05-31",
          start: Date.UTC(2026, 4, 31),
          end: Date.UTC(2026, 5, 1),
          visits: 2,
          activeMs: 120_000,
          foregroundMs: 120_000,
        },
        {
          key: "2026-06-01",
          start: Date.UTC(2026, 5, 1),
          end: Date.UTC(2026, 5, 2),
          visits: 2,
          activeMs: 60_000,
          foregroundMs: 60_000,
        },
      ],
    });
    const vienna = await get<{ items: { key: string; start: number; visits: number }[] }>(
      s,
      "series",
      { from: D1, to: TO, tz: "Europe/Vienna" },
    );
    expect(vienna.items.map((i) => [i.key, i.start, i.visits])).toEqual([
      ["2026-05-30", Date.UTC(2026, 4, 29, 22), 2],
      ["2026-05-31", Date.UTC(2026, 4, 30, 22), 2],
      ["2026-06-01", Date.UTC(2026, 4, 31, 22), 2],
    ]);
  });

  test("series by hour, week (Monday or Sunday start), month and year", async () => {
    const { s } = await seeded();
    type Series = { items: { key: string; visits: number; activeMs: number }[] };
    const rows = async (params: Record<string, string | number>) =>
      (await get<Series>(s, "series", { from: D1, to: TO, ...params })).items.map((i) => [
        i.key,
        i.visits,
        i.activeMs,
      ]);
    expect(await rows({ unit: "week", weekStartsOn: 1 })).toEqual([
      ["2026-05-25", 4, 210_000],
      ["2026-06-01", 2, 60_000],
    ]);
    expect(await rows({ unit: "week", weekStartsOn: 0 })).toEqual([
      ["2026-05-24", 2, 90_000],
      ["2026-05-31", 4, 180_000],
    ]);
    expect(await rows({ unit: "month" })).toEqual([
      ["2026-05", 4, 210_000],
      ["2026-06", 2, 60_000],
    ]);
    expect(await rows({ unit: "year" })).toEqual([["2026", 6, 270_000]]);
    expect(await rows({ unit: "hour", from: D3, to: D3 + 2 * HOUR })).toEqual([
      ["2026-06-01T08", 2, 60_000],
      ["2026-06-01T09", 0, 0],
    ]);
  });

  test("the week start defaults to the user's preference", async () => {
    const { s } = await seeded();
    const week = async () =>
      (await get<{ items: { key: string }[] }>(s, "series", { from: D1, to: TO, unit: "week" }))
        .items[0]?.key;
    expect(await week()).toBe("2026-05-25");
    await s.send("PUT", "/api/v1/preferences", { ...DEFAULT_PREFERENCES, weekStart: "sun" });
    expect(await week()).toBe("2026-05-24");
  });

  test("top domains and top sites", async () => {
    const { s } = await seeded();
    type Domains = {
      items: {
        domain: string;
        visits: number;
        activeMs: number | null;
        foregroundMs: number | null;
        categoryId: number | null;
        category: string | null;
        categoryColor: string | null;
        faviconUrl: string | null;
      }[];
    };
    const domains = await get<Domains>(s, "top-domains", ALL);
    expect(domains.items[0]).toEqual({
      domain: "a.com",
      visits: 3,
      activeMs: 150_000,
      foregroundMs: 180_000,
      categoryId: null,
      category: null,
      categoryColor: null,
      faviconUrl: null,
    });
    expect(domains.items.map((d) => d.domain).sort()).toEqual(["a.com", "b.org", "c.net", "d.io"]);
    expect(domains.items.find((d) => d.domain === "c.net")).toMatchObject({
      visits: 1,
      activeMs: null,
    });
    const byActive = await get<Domains>(s, "top-domains", { ...ALL, by: "active", limit: 2 });
    expect(byActive.items.map((d) => [d.domain, d.activeMs])).toEqual([
      ["a.com", 150_000],
      ["b.org", 120_000],
    ]);
    const sites = await get<{ items: unknown[] }>(s, "top-hosts", { ...ALL, limit: 1 });
    expect(sites.items).toEqual([
      { host: "a.com", visits: 3, activeMs: 150_000, faviconUrl: null },
    ]);
  });

  test("top sites group every path, query and title of a host into one row named by the host", async () => {
    const { env, s, key } = await seeded();
    const at = D2 + 5 * HOUR;
    await env.send(key, [
      ev.visit("t1", at, "https://web.telegram.org/k/", { title: "Alice" }),
      ev.interval(at, at + 30_000, "active", "t1"),
      ev.visit("t2", at + 60_000, "https://web.telegram.org/a/?tgaddr=bob", { title: "Bob" }),
      ev.visit("t3", at + 120_000, "https://web.telegram.org/k/#@family", { title: "Family" }),
      ev.visit("t4", at + 180_000, "https://telegram.org/faq", { title: "Telegram FAQ" }),
    ]);
    type Sites = {
      items: { host: string; visits: number; activeMs: number | null; faviconUrl: string | null }[];
    };
    const sites = await get<Sites>(s, "top-hosts", { from: at, to: at + HOUR });
    expect(sites.items).toEqual([
      { host: "web.telegram.org", visits: 3, activeMs: 30_000, faviconUrl: null },
      { host: "telegram.org", visits: 1, activeMs: 0, faviconUrl: null },
    ]);
    const byActive = await get<Sites>(s, "top-hosts", { ...ALL, by: "active" });
    expect(byActive.items.map((i) => [i.host, i.activeMs])).toEqual([
      ["a.com", 150_000],
      ["b.org", 120_000],
      ["web.telegram.org", 30_000],
      ["telegram.org", 0],
      ["c.net", null],
      ["d.io", null],
    ]);
  });

  test("observed visits add time to top lists but never count as visits", async () => {
    const { env, s, key } = await seeded();
    await env.send(key, [
      ev.visit("o1", D3 + 600_000, "https://b.org/", { source: "observed" }),
      ev.interval(D3 + 600_000, D3 + 610_000, "active", "o1"),
    ]);
    const domains = await get<{ items: { domain: string; visits: number; activeMs: number }[] }>(
      s,
      "top-domains",
      ALL,
    );
    expect(domains.items.find((d) => d.domain === "b.org")).toMatchObject({
      visits: 1,
      activeMs: 130_000,
    });
    expect(await get(s, "summary", ALL)).toMatchObject({ visits: 6, activeMs: 280_000 });
  });

  test("heatmap by weekday (0 = Sunday) and hour in the user's zone", async () => {
    const { s } = await seeded();
    type Heat = {
      visits: { weekday: number; hour: number; visits: number }[];
      active: { weekday: number; hour: number; activeMs: number }[];
    };
    const order = <T extends { weekday: number; hour: number }>(xs: T[]) =>
      [...xs].sort((a, b) => a.weekday - b.weekday || a.hour - b.hour);
    const utc = await get<Heat>(s, "heatmap", ALL);
    expect(order(utc.visits)).toEqual([
      { weekday: 0, hour: 8, visits: 1 },
      { weekday: 0, hour: 9, visits: 1 },
      { weekday: 1, hour: 8, visits: 2 },
      { weekday: 6, hour: 8, visits: 2 },
    ]);
    expect(order(utc.active)).toEqual([
      { weekday: 0, hour: 8, activeMs: 120_000 },
      { weekday: 1, hour: 8, activeMs: 60_000 },
      { weekday: 6, hour: 8, activeMs: 90_000 },
    ]);
    const vienna = await get<Heat>(s, "heatmap", { ...ALL, tz: "Europe/Vienna" });
    expect(order(vienna.visits).map((v) => [v.weekday, v.hour, v.visits])).toEqual([
      [0, 10, 1],
      [0, 11, 1],
      [1, 10, 2],
      [6, 10, 2],
    ]);
  });

  test("devices by device, profile and browser", async () => {
    const { s } = await seeded();
    type Dims = { items: { label: string; visits: number; activeMs: number | null }[] };
    const rows = async (by: string) =>
      (await get<Dims>(s, "devices", { ...ALL, by })).items.map((i) => [
        i.label,
        i.visits,
        i.activeMs,
      ]);
    expect(await rows("device")).toEqual([
      ["Chrome on Windows 11", 5, 270_000],
      ["Other synced devices", 1, null],
    ]);
    expect(await rows("profile")).toEqual([
      ["Chrome on Windows 11 · Default", 5, 270_000],
      ["Other synced devices · Chrome Sync", 1, null],
    ]);
    expect(await rows("browser")).toEqual([["chrome", 6, 270_000]]);
  });

  test("categories, including uncategorized", async () => {
    const { s } = await seeded();
    const { id } = (await (
      await s.send("POST", "/api/v1/categories", { name: "Work", color: "#ff0000" })
    ).json()) as { id: number };
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: id,
      kind: "suffix",
      value: "a.com",
    });
    const { items } = await get<{
      items: {
        categoryId: number | null;
        name: string | null;
        color: string | null;
        visits: number;
        activeMs: number | null;
      }[];
    }>(s, "categories", ALL);
    expect(items.find((c) => c.categoryId === id)).toEqual({
      categoryId: id,
      name: "Work",
      color: "#ff0000",
      visits: 3,
      activeMs: 150_000,
    });
    expect(items.find((c) => c.categoryId === null)).toEqual({
      categoryId: null,
      name: null,
      color: null,
      visits: 3,
      activeMs: 120_000,
    });
  });

  test("new vs returning domains", async () => {
    const { s } = await seeded();
    expect(await get(s, "new-vs-returning", { from: T0, to: TO })).toEqual({
      newDomains: 1,
      returningDomains: 1,
    });
    expect(await get(s, "new-vs-returning", ALL)).toEqual({ newDomains: 4, returningDomains: 0 });
    expect(await get(s, "new-vs-returning", { from: TO, to: TO + HOUR })).toEqual({
      newDomains: 0,
      returningDomains: 0,
    });
  });

  test("revisit frequency buckets", async () => {
    const { env, s, key } = await seeded();
    expect(await get(s, "revisits", ALL)).toEqual({
      items: [
        { bucket: "1", urls: 4 },
        { bucket: "2-3", urls: 1 },
      ],
    });
    await env.send(
      key,
      Array.from({ length: 11 }, (_, i) => ev.visit(`r${i}`, D3 + 1000 * (i + 1), "https://d.io/")),
    );
    expect(await get(s, "revisits", ALL)).toEqual({
      items: [
        { bucket: "1", urls: 3 },
        { bucket: "2-3", urls: 1 },
        { bucket: "11+", urls: 1 },
      ],
    });
  });

  test("compare with the previous period of equal length", async () => {
    const { s } = await seeded();
    const r = await get<{
      current: { visits: number; activeMs: number };
      previous: { visits: number; activeMs: number };
      previousRange: { from: number; to: number };
    }>(s, "compare", { from: D2, to: D3 });
    expect(r.current).toMatchObject({ visits: 2, activeMs: 120_000 });
    expect(r.previous).toMatchObject({ visits: 2, activeMs: 90_000 });
    expect(r.previousRange).toEqual({ from: D1, to: D2 });
  });

  test("activity sessions split by the preferred gap", async () => {
    const { s, profileId } = await seeded();
    const { items } = await get<{ items: unknown[] }>(s, "sessions", ALL);
    expect(items).toEqual([
      {
        start: D3,
        end: D3 + 60_000,
        foregroundMs: 60_000,
        activeMs: 60_000,
        profileIds: [profileId],
        visits: 1,
        topDomains: ["a.com"],
      },
      {
        start: D2,
        end: D2 + 120_000,
        foregroundMs: 120_000,
        activeMs: 120_000,
        profileIds: [profileId],
        visits: 1,
        topDomains: ["b.org"],
      },
      {
        start: D1,
        end: D1 + 660_000,
        foregroundMs: 120_000,
        activeMs: 90_000,
        profileIds: [profileId],
        visits: 2,
        topDomains: ["a.com"],
      },
    ]);
    expect(
      (await get<{ items: unknown[] }>(s, "sessions", { ...ALL, limit: 1 })).items,
    ).toHaveLength(1);
    await s.send("PUT", "/api/v1/preferences", { ...DEFAULT_PREFERENCES, sessionGapMinutes: 5 });
    expect((await get<{ items: unknown[] }>(s, "sessions", ALL)).items).toHaveLength(4);
  });

  test("timeline: visits, intervals, gaps and browser sessions", async () => {
    const { s, profileId } = await seeded();
    const t = await get<{
      range: { from: number; to: number };
      detail: string;
      visits: { start: number; source: string; domain: string }[];
      truncated: boolean;
      intervals: { start: number; end: number; state: string; visitId: number | null }[];
      intervalsTruncated: boolean;
      gaps: unknown[];
      browserSessions: unknown[];
    }>(s, "timeline", ALL);
    expect([t.detail, t.range]).toEqual(["visits", ALL]);
    expect(t.visits.map((v) => [v.start, v.domain, v.source])).toEqual([
      [D1, "a.com", "navigation"],
      [D1 + 600_000, "a.com", "navigation"],
      [D2, "b.org", "navigation"],
      [D2 + HOUR, "d.io", "import"],
      [D3, "a.com", "navigation"],
      [D3 + 300_000, "c.net", "synced"],
    ]);
    expect(t.intervals.map((i) => [i.start, i.end, i.state])).toEqual([
      [D1, D1 + 60_000, "active"],
      [D1 + 600_000, D1 + 630_000, "active"],
      [D1 + 630_000, D1 + 660_000, "idle"],
      [D2, D2 + 120_000, "active"],
      [D3, D3 + 60_000, "active"],
    ]);
    expect(t.gaps).toEqual([
      { start: D2 + 2 * HOUR, end: D2 + 3 * HOUR, cause: "sleep", profileId },
    ]);
    expect(t.browserSessions).toEqual([{ start: D1, end: null, profileId, endReason: null }]);
    expect([t.truncated, t.intervalsTruncated]).toEqual([false, false]);
    const narrow = await get<{ visits: unknown[]; gaps: unknown[] }>(s, "timeline", {
      from: D3,
      to: TO,
    });
    expect([narrow.visits.length, narrow.gaps.length]).toEqual([2, 0]);
  });

  test("timeline accepts at most a month and a DST hour", async () => {
    const { s } = await seeded();
    const status = async (query: string) => (await s.get(`/api/v1/stats/timeline?${query}`)).status;
    expect(await status(`from=${D1}&to=${D1 + 31 * DAY + HOUR}`)).toBe(200);
    expect(await status(`from=${D1}&to=${D1 + 31 * DAY + HOUR + 1}`)).toBe(400);
    // Without `from` the range starts at the first visit, which fits here.
    expect(await status(`to=${TO}`)).toBe(200);
    expect(await status(`to=${D1 + 40 * DAY}`)).toBe(400);
  });

  test("timeline grouped by a resolution for long ranges", async () => {
    const { s, profileId } = await seeded();
    const t = await get<{
      detail: string;
      resolution: number;
      visitGroups: {
        profileId: number;
        start: number;
        end: number;
        count: number;
        domain: string;
      }[];
      activitySegments: {
        profileId: number;
        start: number;
        end: number;
        state: string;
        states: { state: string; ms: number }[];
      }[];
      gaps: unknown[];
      browserSessions: unknown[];
    }>(s, "timeline", { ...ALL, resolution: HOUR });
    expect([t.detail, t.resolution]).toEqual(["grouped", HOUR]);
    expect(
      t.visitGroups
        .filter((g) => g.profileId === profileId)
        .map((g) => [g.start, g.end, g.count, g.domain]),
    ).toEqual([
      [D1, D1 + 600_000, 2, "a.com"],
      // The imported d.io visit starts exactly one step later, so it joins; the tie goes to the first.
      [D2, D2 + HOUR, 2, "b.org"],
      [D3, D3, 1, "a.com"],
    ]);
    expect(t.visitGroups.map((g) => g.domain).sort()).toEqual(["a.com", "a.com", "b.org", "c.net"]);
    expect(t.activitySegments.map((x) => [x.start, x.end, x.state, x.states])).toEqual([
      [
        D1,
        D1 + 660_000,
        "active",
        [
          { state: "active", ms: 90_000 },
          { state: "idle", ms: 30_000 },
        ],
      ],
      [D2, D2 + 120_000, "active", [{ state: "active", ms: 120_000 }]],
      [D3, D3 + 60_000, "active", [{ state: "active", ms: 60_000 }]],
    ]);
    expect(t.gaps).toHaveLength(1);
    expect(t.browserSessions).toHaveLength(1);
    const filtered = await get<{ visitGroups: { domain: string }[] }>(s, "timeline", {
      ...ALL,
      resolution: HOUR,
      q: "domain:b.org",
    });
    expect(filtered.visitGroups.map((g) => g.domain)).toEqual(["b.org"]);
    expect((await s.get(`/api/v1/stats/timeline?resolution=1000`)).status).toBe(422);
  });

  test("domain detail", async () => {
    const { s } = await seeded();
    const { id } = (await (
      await s.send("POST", "/api/v1/categories", { name: "Work", color: "#ff0000" })
    ).json()) as { id: number };
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: id,
      kind: "domain",
      value: "a.com",
    });
    const d = await get<{
      trend: { items: { visits: number }[] };
      topHosts: { host: string; visits: number }[];
      recentPages: { url: string; at: number }[];
      devices: { label: string; visits: number }[];
    }>(s, "domain/A.com", { from: D1, to: TO });
    expect(d).toMatchObject({
      domain: "a.com",
      firstVisit: D1,
      lastVisit: D3,
      visits: 3,
      activeMs: 150_000,
      uniquePages: 2,
      avgVisitActiveMs: 50_000,
      category: { id, name: "Work", color: "#ff0000", source: "rule" },
    });
    expect(d.trend.items.map((i) => i.visits)).toEqual([2, 0, 1]);
    expect(d.topHosts.map((p) => [p.host, p.visits])).toEqual([["a.com", 3]]);
    expect(d.recentPages.map((p) => p.at)).toEqual([D3, D1 + 600_000, D1]);
    expect(d.devices.map((x) => [x.label, x.visits])).toEqual([["Chrome on Windows 11", 3]]);
    expect((await s.get("/api/v1/stats/domain/nowhere.example")).status).toBe(404);
  });

  test("domain detail of a domain only another user visited is empty", async () => {
    const { env } = await seeded();
    const bob = env.session(env.user("bob").user.id);
    const d = await get<{ visits: number; firstVisit: number | null; topHosts: unknown[] }>(
      bob,
      "domain/a.com",
    );
    expect(d).toMatchObject({ visits: 0, firstVisit: null, topHosts: [], faviconUrl: null });
  });

  test("every endpoint is scoped to the user", async () => {
    const { env } = await seeded();
    const bob = env.session(env.user("bob").user.id);
    for (const path of ["top-domains", "top-hosts", "devices", "categories", "revisits"]) {
      expect(await get(bob, path, ALL)).toEqual({ items: [] });
    }
    expect(await get(bob, "sessions", ALL)).toEqual({ items: [] });
    expect(await get(bob, "heatmap", ALL)).toEqual({ visits: [], active: [] });
    const timeline = await get<{
      visits: unknown[];
      intervals: unknown[];
      gaps: unknown[];
      browserSessions: unknown[];
    }>(bob, "timeline", ALL);
    expect([timeline.visits, timeline.intervals, timeline.gaps, timeline.browserSessions]).toEqual([
      [],
      [],
      [],
      [],
    ]);
  });

  test("parameters are validated", async () => {
    const { s } = await seeded();
    for (const path of [
      "series?unit=decade",
      "series?weekStartsOn=2",
      "top-domains?limit=101",
      "top-hosts?by=time",
      "devices?by=os",
      "sessions?limit=0",
      "summary?from=yesterday",
      "domain/a.com?unit=year",
    ]) {
      expect([path, (await s.get(`/api/v1/stats/${path}`)).status]).toEqual([path, 422]);
    }
    expect((await s.get("/api/v1/stats/summary?tz=Nowhere/City")).status).toBe(400);
    expect((await s.get("/api/v1/stats/summary?q=type:nope")).status).toBe(400);
  });
});

describe("time buckets", () => {
  const hours = (b: { start: number; end: number }) => (b.end - b.start) / HOUR;

  test("days around the spring and autumn DST changes in Europe/Vienna", () => {
    const spring = buckets(Date.UTC(2026, 2, 28), Date.UTC(2026, 2, 31), "day", "Europe/Vienna", 1);
    expect(spring.map((b) => [b.key, hours(b)])).toEqual([
      ["2026-03-28", 24],
      ["2026-03-29", 23],
      ["2026-03-30", 24],
      ["2026-03-31", 24],
    ]);
    expect(spring[0]?.start).toBe(Date.UTC(2026, 2, 27, 23));
    expect(spring[2]?.start).toBe(Date.UTC(2026, 2, 29, 22));
    const autumn = buckets(Date.UTC(2026, 9, 25), Date.UTC(2026, 9, 26), "day", "Europe/Vienna", 1);
    expect(autumn.map((b) => [b.key, hours(b)])).toEqual([
      ["2026-10-25", 25],
      ["2026-10-26", 24],
    ]);
  });

  test("buckets tile the range without gaps or overlaps", () => {
    const bs = buckets(Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1), "day", "Europe/Vienna", 1);
    expect(bs.length).toBe(366);
    for (let i = 1; i < bs.length; i++) expect(bs[i]?.start).toBe(bs[i - 1]?.end ?? -1);
  });

  test("weeks start on Monday or Sunday", () => {
    const wednesday = Date.UTC(2026, 5, 3, 12);
    expect(buckets(wednesday, wednesday + 1, "week", "UTC", 1)).toEqual([
      { key: "2026-06-01", start: Date.UTC(2026, 5, 1), end: Date.UTC(2026, 5, 8) },
    ]);
    expect(buckets(wednesday, wednesday + 1, "week", "UTC", 0)).toEqual([
      { key: "2026-05-31", start: Date.UTC(2026, 4, 31), end: Date.UTC(2026, 5, 7) },
    ]);
    const monday = Date.UTC(2026, 5, 1, 0);
    expect(buckets(monday, monday + 1, "week", "UTC", 1)[0]?.key).toBe("2026-06-01");
    expect(buckets(monday, monday + 1, "week", "UTC", 0)[0]?.key).toBe("2026-05-31");
    // Regression: a week starting in the previous month or year is keyed by its real date.
    const july = Date.UTC(2026, 6, 1);
    expect(buckets(july, july + 1, "week", "UTC", 1)[0]?.key).toBe("2026-06-29");
    const newYear = Date.UTC(2027, 0, 1);
    expect(buckets(newYear, newYear + 1, "week", "UTC", 1)[0]?.key).toBe("2026-12-28");
    // A week containing the autumn DST change is 169 hours long.
    const w = buckets(Date.UTC(2026, 9, 22), Date.UTC(2026, 9, 23), "week", "Europe/Vienna", 1);
    expect(w.map((b) => [b.key, hours(b)])).toEqual([["2026-10-19", 169]]);
  });

  test("months and years roll over correctly", () => {
    const months = buckets(Date.UTC(2026, 10, 15), Date.UTC(2027, 1, 1), "month", "UTC", 1);
    expect(months.map((b) => b.key)).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(months[1]).toEqual({
      key: "2026-12",
      start: Date.UTC(2026, 11, 1),
      end: Date.UTC(2027, 0, 1),
    });
    const years = buckets(Date.UTC(2025, 5, 1), Date.UTC(2026, 11, 31), "year", "Europe/Vienna", 1);
    expect(years.map((b) => [b.key, b.start])).toEqual([
      ["2025", Date.UTC(2024, 11, 31, 23)],
      ["2026", Date.UTC(2025, 11, 31, 23)],
    ]);
  });

  test("the number of buckets is capped", () => {
    expect(buckets(0, 10 * 365 * DAY, "hour", "UTC", 1)).toHaveLength(2000);
    expect(buckets(DAY, DAY, "day", "UTC", 1)).toEqual([]);
  });

  test("offset segments split exactly at the DST change", () => {
    const from = Date.UTC(2026, 2, 28);
    const to = Date.UTC(2026, 2, 31);
    expect(offsetSegments(from, to, "Europe/Vienna")).toEqual([
      { start: from, end: Date.UTC(2026, 2, 29, 1), offset: HOUR },
      { start: Date.UTC(2026, 2, 29, 1), end: to, offset: 2 * HOUR },
    ]);
    expect(offsetSegments(from, to, "UTC")).toEqual([{ start: from, end: to, offset: 0 }]);
    const autumn = offsetSegments(Date.UTC(2026, 9, 24), Date.UTC(2026, 9, 27), "Europe/Vienna");
    expect(autumn.map((x) => [x.end, x.offset])).toEqual([
      [Date.UTC(2026, 9, 25, 1), 2 * HOUR],
      [Date.UTC(2026, 9, 27), HOUR],
    ]);
  });
});
