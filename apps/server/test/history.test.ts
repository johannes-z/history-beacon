import { describe, expect, test } from "bun:test";
import { DAY, ev, setup, T0, type Client } from "./helpers.ts";

type Item = {
  id: number;
  title: string;
  url: string;
  domain: string;
  deviceName: string;
  profileName: string;
  browser: string;
  source: string;
  activeMs: number | null;
  durationMs: number | null;
  groupKey: string | null;
  sessionId: number | null;
  qualifiers: string[];
};
type Page = { items: Item[]; nextCursor: string | null };

/**
 * Two tracked devices plus an imported and a synced visit:
 * a1..a3 on "Chrome on Windows 11" (chrome), b1/b2 on "Work laptop" (edge).
 */
async function seeded() {
  const env = setup();
  const { user, syncCode } = env.user();
  const a = await env.join(syncCode);
  const b = await env.join(syncCode, { detectedDeviceName: "Work laptop", browser: "edge" });
  await env.send(a, [
    ev.sessionStart("s1", T0 - DAY),
    ev.visit("a1", T0, "https://github.com/org/repo/pull/12", { title: "Fix TypeScript build" }),
    ev.visit("a2", T0 + 60_000, "https://docs.github.com/en/actions", {
      title: "GitHub Actions documentation",
      openerVisitId: "a1",
      qualifiers: ["from_address_bar"],
    }),
    ev.visit("a3", T0 + 120_000, "https://react.dev/learn", {
      title: "React documentation",
      transition: "typed",
      windowId: 2,
    }),
    ev.interval(T0, T0 + 60_000, "active", "a1"),
    ev.interval(T0 + 120_000, T0 + 500_000, "active", "a3"),
    ev.end("a1", T0 + 60_000),
    ev.detached("i1", T0 - DAY, "https://old.example.net/", "import", "Old import"),
    ev.detached("y1", T0 + 400_000, "https://m.wikipedia.org/wiki/X", "synced", "Wiki mobile"),
  ]);
  await env.send(b, [
    ev.sessionStart("s2", T0),
    ev.visit("b1", T0 + 200_000, "https://news.example.org/a", {
      title: "Daily news",
      transition: "reload",
      sessionId: "s2",
    }),
    ev.visit("b2", T0 + 300_000, "https://shop.example.com/50%25off", {
      title: "Sale 50% off",
      sessionId: "s2",
    }),
    ev.interval(T0 + 200_000, T0 + 230_000, "active", "b1"),
  ]);
  const s = env.session(user.id);
  return { env, s, a, b, user };
}

const list = async (s: Client, params: Record<string, string> = {}) => {
  const res = await s.get(`/api/v1/visits?${new URLSearchParams(params)}`);
  if (res.status !== 200) throw new Error(`visits returned ${res.status}`);
  return (await res.json()) as Page;
};
const titles = async (s: Client, q: string, extra: Record<string, string> = {}) =>
  (await list(s, { q, ...extra })).items.map((i) => i.title);
const sorted = (xs: string[]) => [...xs].sort();

describe("search grammar", () => {
  test("bare terms, phrases and negation", async () => {
    const { s } = await seeded();
    expect(await titles(s, "documentation")).toEqual([
      "React documentation",
      "GitHub Actions documentation",
    ]);
    expect(await titles(s, '"actions documentation"')).toEqual(["GitHub Actions documentation"]);
    expect(sorted(await titles(s, "-documentation"))).toEqual(
      sorted(["Fix TypeScript build", "Daily news", "Sale 50% off", "Old import", "Wiki mobile"]),
    );
    // Bare terms also match URL and host.
    expect(await titles(s, "wikipedia")).toEqual(["Wiki mobile"]);
  });

  test("bare terms match inside words, so a shorter term finds at least as much", async () => {
    const { s } = await seeded();
    const github = sorted(["GitHub Actions documentation", "Fix TypeScript build"]);
    expect(sorted(await titles(s, "github"))).toEqual(github);
    expect(sorted(await titles(s, "git"))).toEqual(github);
    expect(sorted(await titles(s, "itHu"))).toEqual(github);
    expect(sorted(await titles(s, "hu"))).toEqual(github);
  });

  test("domain:, its alias site:, host:, title: and url:", async () => {
    const { s } = await seeded();
    const github = ["GitHub Actions documentation", "Fix TypeScript build"];
    expect(await titles(s, "domain:github.com")).toEqual(github);
    expect(await titles(s, "site:GitHub.com")).toEqual(github);
    expect(await titles(s, "domain:hub.com")).toEqual([]);
    expect(await titles(s, "host:docs.github.com")).toEqual(["GitHub Actions documentation"]);
    expect(await titles(s, "host:github.com")).toEqual(["Fix TypeScript build"]);
    expect(await titles(s, "title:typescript")).toEqual(["Fix TypeScript build"]);
    expect(await titles(s, "title:github")).toEqual(["GitHub Actions documentation"]);
    expect(await titles(s, "url:/en/actions")).toEqual(["GitHub Actions documentation"]);
  });

  test("terms under three characters use LIKE with escaped wildcards", async () => {
    const { s } = await seeded();
    expect(await titles(s, "url:%")).toEqual(["Sale 50% off"]);
    expect(await titles(s, "url:_")).toEqual([]);
    expect(await titles(s, "title:50")).toEqual(["Sale 50% off"]);
    expect(await titles(s, "wi")).toEqual(["Wiki mobile"]);
  });

  test("FTS operators in user input are inert", async () => {
    const { s } = await seeded();
    expect(await titles(s, "doc*")).toEqual([]);
    expect(await titles(s, "React OR Daily")).toEqual([]);
    expect(await titles(s, "NEAR(react")).toEqual([]);
    expect(await titles(s, "title:react^")).toEqual([]);
  });

  test("after:/before: are dates or datetimes in the requested time zone", async () => {
    const { s } = await seeded();
    expect(await titles(s, "before:2026-06-01")).toEqual(["Old import"]);
    expect((await titles(s, "after:2026-06-01")).length).toBe(6);
    expect(await titles(s, "after:2026-06-01T10:05", { tz: "Europe/Vienna" })).toEqual([
      "Wiki mobile",
      "Sale 50% off",
    ]);
    expect(await titles(s, "before:2026-06-01T10:01", { tz: "Europe/Vienna" })).toEqual([
      "Fix TypeScript build",
      "Old import",
    ]);
    expect(await titles(s, "after:2026-06-01T08:01 before:2026-06-01T08:03")).toEqual([
      "React documentation",
      "GitHub Actions documentation",
    ]);
  });

  test("device: matches a case-insensitive name prefix, quoted names, repeated keys OR, negation", async () => {
    const { s } = await seeded();
    const work = ["Sale 50% off", "Daily news"];
    expect(await titles(s, 'device:"work laptop"')).toEqual(work);
    expect(await titles(s, "device:WORK")).toEqual(work);
    expect(sorted(await titles(s, "device:chrome"))).toEqual(
      sorted([
        "React documentation",
        "GitHub Actions documentation",
        "Fix TypeScript build",
        "Old import",
      ]),
    );
    expect((await titles(s, "device:work device:chrome")).length).toBe(6);
    expect(await titles(s, 'device:"Other synced"')).toEqual(["Wiki mobile"]);
    expect(await titles(s, "-device:chrome -device:work")).toEqual(["Wiki mobile"]);
    expect(await titles(s, "device:laptop")).toEqual([]);
  });

  test('the `and` keyword separates terms in any case; a quoted "and" is a search term', async () => {
    const { s } = await seeded();
    expect(await titles(s, "device:work and type:reload")).toEqual(["Daily news"]);
    expect(await titles(s, "device:work AND sale")).toEqual(["Sale 50% off"]);
    expect(await titles(s, '"and"')).toEqual([]);
  });

  test("profile: and browser:", async () => {
    const { env, s, b } = await seeded();
    const profileId = env.db
      .query<{ profile_id: number }, [string]>(
        "SELECT profile_id FROM api_keys WHERE installation_id = ?",
      )
      .get(b.installationId)?.profile_id;
    expect(
      (await s.send("PUT", `/api/v1/profiles/${profileId}`, { name: "Work profile" })).status,
    ).toBe(200);
    expect(await titles(s, "profile:work")).toEqual(["Sale 50% off", "Daily news"]);
    expect(await titles(s, 'profile:"chrome sync"')).toEqual(["Wiki mobile"]);
    expect(await titles(s, "browser:edge")).toEqual(["Sale 50% off", "Daily news"]);
    expect((await titles(s, "browser:chrome")).length).toBe(5);
    expect((await titles(s, "browser:edge browser:chrome")).length).toBe(7);
    expect(await titles(s, "browser:brave")).toEqual([]);
  });

  test("duration: compares active time; unmeasured visits never match", async () => {
    const { s } = await seeded();
    expect(await titles(s, "duration:>300s")).toEqual(["React documentation"]);
    expect(await titles(s, "duration:<1m")).toEqual([
      "Sale 50% off",
      "Daily news",
      "GitHub Actions documentation",
    ]);
    expect(await titles(s, "duration:>=1m")).toEqual([
      "React documentation",
      "Fix TypeScript build",
    ]);
    expect(await titles(s, "duration:60s")).toEqual([
      "React documentation",
      "Fix TypeScript build",
    ]);
    expect(await titles(s, "duration:=60000ms")).toEqual(["Fix TypeScript build"]);
    expect(await titles(s, "duration:<=0.5m")).toEqual([
      "Sale 50% off",
      "Daily news",
      "GitHub Actions documentation",
    ]);
  });

  test("type: and source:", async () => {
    const { s } = await seeded();
    expect(await titles(s, "type:reload")).toEqual(["Daily news"]);
    expect(await titles(s, "type:typed type:reload")).toEqual([
      "Daily news",
      "React documentation",
    ]);
    expect(await titles(s, "source:import")).toEqual(["Old import"]);
    expect(await titles(s, "source:synced")).toEqual(["Wiki mobile"]);
    expect((await titles(s, "source:live")).length).toBe(5);
    expect(await titles(s, "-source:live")).toEqual(["Wiki mobile", "Old import"]);
    expect(await titles(s, "source:import source:synced")).toEqual(["Wiki mobile", "Old import"]);
  });

  test("weekday: and hour: use the requested zone across DST changes, like the heatmap", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    const at = (iso: string, title: string) =>
      ev.detached(title, Date.parse(iso), `https://example.com/${title}`, "import", title);
    await env.send(key, [
      at("2025-10-26T00:30:00Z", "before-fall"), // Vienna CEST: Sunday 02:30
      at("2025-10-26T01:30:00Z", "after-fall"), // CET: Sunday 02:30 again
      at("2026-03-28T23:30:00Z", "sat-utc"), // CET: Sunday 00:30
      at("2026-03-29T00:30:00Z", "before-spring"), // CET: Sunday 01:30
      at("2026-03-29T22:30:00Z", "after-spring"), // CEST: Monday 00:30
    ]);
    expect(env.count("visits")).toBe(5);
    const s = env.session(user.id);
    const vienna = { tz: "Europe/Vienna" };
    expect(sorted(await titles(s, "weekday:sun hour:2", vienna))).toEqual([
      "after-fall",
      "before-fall",
    ]);
    expect(await titles(s, "weekday:monday", vienna)).toEqual(["after-spring"]);
    expect(await titles(s, "weekday:sun hour:0", vienna)).toEqual(["sat-utc"]);
    expect(await titles(s, "weekday:sat hour:23")).toEqual(["sat-utc"]);
    expect(sorted(await titles(s, "hour:0 hour:1", vienna))).toEqual(
      sorted(["sat-utc", "before-spring", "after-spring"]),
    );
    expect((await titles(s, "-weekday:sun", vienna)).length).toBe(1);

    // Every heatmap cell drills down to exactly its own visits, for all time and within a range.
    const spring = { from: String(Date.parse("2026-03-01")), to: String(Date.parse("2026-04-01")) };
    for (const range of [{}, spring]) {
      const params = new URLSearchParams({ ...vienna, ...range });
      const heat = (await (await s.get(`/api/v1/stats/heatmap?${params}`)).json()) as {
        visits: { weekday: number; hour: number; visits: number }[];
      };
      expect(heat.visits.length).toBeGreaterThan(0);
      for (const cell of heat.visits) {
        const day = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][cell.weekday] ?? "";
        const q = `weekday:${day} hour:${cell.hour}`;
        expect([q, (await titles(s, q, { ...vienna, ...range })).length]).toEqual([q, cell.visits]);
      }
    }
  });

  test("category: matches the user's category names by prefix", async () => {
    const { env, s } = await seeded();
    const { id } = (await (
      await s.send("POST", "/api/v1/categories", { name: "Development", color: "#123456" })
    ).json()) as { id: number };
    await s.send("POST", "/api/v1/category-rules", {
      categoryId: id,
      kind: "suffix",
      value: "github.com",
    });
    expect(await titles(s, "category:dev")).toEqual([
      "GitHub Actions documentation",
      "Fix TypeScript build",
    ]);
    expect((await titles(s, "-category:dev")).length).toBe(5);
    // Another user's category with the same name doesn't leak into alice's results.
    const bob = env.session(env.user("bob").user.id);
    expect(await titles(bob, "category:dev")).toEqual([]);
  });

  test("syntax errors are 400 with positions; unknown time zones are 400", async () => {
    const { s } = await seeded();
    for (const [q, code] of [
      ["browser:firefox", "invalid_browser"],
      ["duration:abc", "invalid_duration"],
      ["type:teleport", "invalid_type"],
      ["source:rumor", "invalid_source"],
      ["domain:", "empty_value"],
      ['title:"open', "unterminated_quote"],
      ["after:2026-13-45", "invalid_date"],
      ["weekday:someday", "invalid_weekday"],
      ["hour:25", "invalid_hour"],
    ] as const) {
      const res = await s.get(`/api/v1/visits?q=${encodeURIComponent(q)}`);
      const body = (await res.json()) as {
        code: string;
        errors: { code: string; start: number }[];
      };
      expect([q, res.status, body.code, body.errors[0]?.code]).toEqual([
        q,
        400,
        "search_syntax",
        code,
      ]);
    }
    expect((await s.get("/api/v1/visits?tz=Mars/Olympus")).status).toBe(400);
  });

  test("observed visits (tabs found open at startup) are never history entries", async () => {
    const { env, s, a } = await seeded();
    await env.send(a, [
      ev.visit("o1", T0 + 600_000, "https://observed.example/", { source: "observed" }),
    ]);
    expect(await titles(s, "observed")).toEqual([]);
    expect((await list(s)).items.length).toBe(7);
  });
});

describe("listing", () => {
  test("rows carry device, profile, browser, domain, qualifiers and durations", async () => {
    const { s } = await seeded();
    const { items } = await list(s, { q: "host:docs.github.com" });
    expect(items[0]).toMatchObject({
      url: "https://docs.github.com/en/actions",
      domain: "github.com",
      host: "docs.github.com",
      deviceName: "Chrome on Windows 11",
      profileName: "Default",
      browser: "chrome",
      transition: "link",
      qualifiers: ["from_address_bar"],
      source: "navigation",
      activeMs: 0,
      durationMs: null,
      endedAt: null,
      groupKey: null,
    });
    const synced = (await list(s, { q: "source:synced" })).items[0];
    expect(synced).toMatchObject({
      deviceName: "Other synced devices",
      profileName: "Chrome Sync",
      activeMs: null,
      sessionId: null,
    });
  });

  test("sorts by every key in both directions", async () => {
    const { s } = await seeded();
    const by = async (sort: string, dir: string) =>
      (await list(s, { sort, dir })).items.map((i) => i.title);
    expect(await by("title", "asc")).toEqual([
      "Daily news",
      "Fix TypeScript build",
      "GitHub Actions documentation",
      "Old import",
      "React documentation",
      "Sale 50% off",
      "Wiki mobile",
    ]);
    expect((await by("title", "desc"))[0]).toBe("Wiki mobile");
    expect(await by("active", "desc")).toEqual([
      "React documentation",
      "Fix TypeScript build",
      "Daily news",
      "Sale 50% off",
      "GitHub Actions documentation",
      "Wiki mobile",
      "Old import",
    ]);
    expect((await by("foreground", "desc"))[0]).toBe("React documentation");
    expect((await by("duration", "desc"))[0]).toBe("Fix TypeScript build");
    expect(await by("time", "asc")).toEqual([
      "Old import",
      "Fix TypeScript build",
      "GitHub Actions documentation",
      "React documentation",
      "Daily news",
      "Sale 50% off",
      "Wiki mobile",
    ]);
    expect((await by("domain", "asc")).slice(0, 3)).toEqual([
      "Sale 50% off",
      "Old import",
      "Daily news",
    ]);
  });

  test("grouping makes groups contiguous and labels each row", async () => {
    const { s } = await seeded();
    const domain = (await list(s, { group: "domain" })).items;
    expect(domain.map((i) => i.groupKey)).toEqual([
      "example.com",
      "example.net",
      "example.org",
      "github.com",
      "github.com",
      "react.dev",
      "wikipedia.org",
    ]);
    // Within a group the sort applies (newest first).
    expect(domain.slice(3, 5).map((i) => i.title)).toEqual([
      "GitHub Actions documentation",
      "Fix TypeScript build",
    ]);
    const device = (await list(s, { group: "device" })).items.map((i) => i.groupKey);
    expect(device).toEqual([
      "Chrome on Windows 11",
      "Chrome on Windows 11",
      "Chrome on Windows 11",
      "Chrome on Windows 11",
      "Other synced devices",
      "Work laptop",
      "Work laptop",
    ]);
    const session = (await list(s, { group: "session" })).items;
    expect(session.slice(0, 2).map((i) => [i.groupKey, i.sessionId])).toEqual([
      ["0", null],
      ["0", null],
    ]);
    expect(new Set(session.map((i) => i.groupKey)).size).toBe(3);
    const date = (await list(s, { group: "date" })).items;
    expect(date.every((i) => i.groupKey === null)).toBe(true);
  });

  test("cursor pages reproduce the unpaged order for every sort and grouping", async () => {
    const { s } = await seeded();
    for (const group of ["none", "domain", "device", "session"]) {
      for (const sort of ["time", "duration", "active", "foreground", "title", "domain"]) {
        for (const dir of ["desc", "asc"]) {
          const all = (await list(s, { sort, dir, group })).items.map((i) => i.id);
          const paged: number[] = [];
          let cursor: string | null = null;
          do {
            const page: Page = await list(s, {
              sort,
              dir,
              group,
              limit: "2",
              ...(cursor ? { cursor } : {}),
            });
            paged.push(...page.items.map((i) => i.id));
            cursor = page.nextCursor;
          } while (cursor);
          expect([group, sort, dir, paged]).toEqual([group, sort, dir, all]);
        }
      }
    }
  });

  test("the last page has no cursor; parameters are validated", async () => {
    const { s } = await seeded();
    expect((await list(s, { limit: "7" })).nextCursor).toBeNull();
    expect((await list(s, { limit: "6" })).nextCursor).not.toBeNull();
    for (const query of [
      "limit=0",
      "limit=501",
      "sort=random",
      "dir=up",
      "group=planet",
      "from=abc",
    ]) {
      expect([query, (await s.get(`/api/v1/visits?${query}`)).status]).toEqual([query, 422]);
    }
    for (const cursor of [
      "not-base64-json",
      Buffer.from('{"a":1}').toString("base64url"),
      Buffer.from("[{}]").toString("base64url"),
    ]) {
      expect((await s.get(`/api/v1/visits?cursor=${cursor}`)).status).toBe(400);
    }
  });

  test("from/to bound the range (to exclusive)", async () => {
    const { s } = await seeded();
    const r = await list(s, {
      from: String(T0),
      to: String(T0 + 120_000),
      sort: "time",
      dir: "asc",
    });
    expect(r.items.map((i) => i.title)).toEqual([
      "Fix TypeScript build",
      "GitHub Actions documentation",
    ]);
  });
});

describe("visit detail", () => {
  test("returns title history, intervals and the opener", async () => {
    const { env, s, a } = await seeded();
    await env.send(a, [ev.title("a1", T0 + 30_000, "Fix TypeScript build · PR #12")]);
    const id = (clientId: string) =>
      env.db
        .query<{ id: number }, [string]>("SELECT id FROM visits WHERE client_id = ?")
        .get(clientId)?.id;
    const a1 = (await (await s.get(`/api/v1/visits/${id("a1")}`)).json()) as {
      visit: Item;
      titles: { title: string; observedAt: number }[];
      intervals: { start: number; end: number; state: string }[];
      openerVisitId: number | null;
    };
    expect(a1.visit.title).toBe("Fix TypeScript build · PR #12");
    expect(a1.visit.durationMs).toBe(60_000);
    expect(a1.titles).toEqual([
      { title: "Fix TypeScript build", observedAt: T0 },
      { title: "Fix TypeScript build · PR #12", observedAt: T0 + 30_000 },
    ]);
    expect(a1.intervals).toEqual([{ start: T0, end: T0 + 60_000, state: "active" }]);
    const a2 = (await (await s.get(`/api/v1/visits/${id("a2")}`)).json()) as {
      openerVisitId: number;
    };
    expect(a2.openerVisitId).toBe(id("a1") ?? -1);
    expect((await s.get("/api/v1/visits/999999")).status).toBe(404);
    expect((await s.get("/api/v1/visits/abc")).status).toBe(422);
  });

  test("an older title snapshot doesn't replace a newer title", async () => {
    const { env, s, a } = await seeded();
    await env.send(a, [ev.title("a3", T0 + 300_000, "Newest")]);
    await env.send(a, [ev.title("a3", T0 + 200_000, "Older")]);
    expect(await titles(s, "host:react.dev")).toEqual(["Newest"]);
  });
});

describe("deleting history", () => {
  test("by filter: only matching visits, tombstoned against re-delivery, strings pruned", async () => {
    const { env, s, a } = await seeded();
    const res = await s.send("DELETE", "/api/v1/visits", { q: "domain:github.com" });
    expect(await res.json()).toEqual({ deleted: 2 });
    expect(await titles(s, "github")).toEqual([]);
    expect((await list(s)).items.length).toBe(5);
    const again = await env.send(a, [
      ev.visit("a1", T0, "https://github.com/org/repo/pull/12"),
      ev.interval(T0 + 10_000, T0 + 20_000, "active", "a2"),
      ev.end("a2", T0 + 90_000),
    ]);
    expect(again.results.map((r) => r.status)).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect(env.db.query("SELECT count(*) AS c FROM urls WHERE url LIKE '%github%'").get()).toEqual({
      c: 0,
    });
    expect(
      env.db.query("SELECT count(*) AS c FROM activity_intervals WHERE visit_id IS NULL").get(),
    ).toEqual({ c: 0 });
  });

  test("by range, in the requested time zone, leaving other users alone", async () => {
    const { env, s } = await seeded();
    const bob = env.user("bob");
    const bobKey = await env.join(bob.syncCode);
    await env.send(bobKey, [
      ev.sessionStart("s1", T0),
      ev.visit("x", T0 + 1000, "https://github.com/"),
    ]);
    const res = await s.send("DELETE", "/api/v1/visits?tz=Europe/Vienna", {
      q: "before:2026-06-01T10:01",
    });
    expect(await res.json()).toEqual({ deleted: 2 });
    expect(await titles(env.session(bob.user.id), "")).toEqual(["Title of https://github.com/"]);
    const ranged = await s.send("DELETE", "/api/v1/visits", {
      from: T0 + 300_000,
      to: T0 + 400_001,
    });
    expect(await ranged.json()).toEqual({ deleted: 2 });
  });

  test("by ids: unknown ids are ignored; the body is validated", async () => {
    const { s } = await seeded();
    const ids = (await list(s, { q: "source:live" })).items.map((i) => i.id);
    expect(
      await (await s.send("DELETE", "/api/v1/visits", { ids: [...ids, 999_999] })).json(),
    ).toEqual({
      deleted: 5,
    });
    expect((await s.send("DELETE", "/api/v1/visits", { ids: ["x"] })).status).toBe(422);
    expect((await s.send("DELETE", "/api/v1/visits", { q: "browser:netscape" })).status).toBe(400);
  });
});

describe("export", () => {
  test("JSON export of the current filter, with ISO UTC timestamps", async () => {
    const { s } = await seeded();
    const res = await s.get(`/api/v1/visits/export?q=${encodeURIComponent("domain:github.com")}`);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="history.json"');
    const rows = (await res.json()) as Record<string, unknown>[];
    expect(rows.map((r) => r.url)).toEqual([
      "https://docs.github.com/en/actions",
      "https://github.com/org/repo/pull/12",
    ]);
    expect(rows[1]).toMatchObject({
      startedAt: "2026-06-01T08:00:00.000Z",
      endedAt: "2026-06-01T08:01:00.000Z",
      durationMs: 60_000,
      activeMs: 60_000,
      deviceName: "Chrome on Windows 11",
    });
    expect(rows[0]?.endedAt).toBeNull();
    expect(rows[0]).not.toHaveProperty("groupKey");
  });

  test("CSV export quotes separators and quotes", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    await env.send(key, [
      ev.sessionStart("s1", T0),
      ev.visit("v1", T0, "https://a.com/", { title: 'Hello, "world"\nnext' }),
      ev.visit("v2", T0 + 1, "https://b.com/", { title: "+1 -2 @x" }),
    ]);
    const res = await env.session(user.id).get("/api/v1/visits/export?format=csv");
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="history.csv"');
    const csv = await res.text();
    expect(csv.split("\n")[0]).toBe(
      "startedAt,endedAt,durationMs,foregroundMs,activeMs,url,title,host,domain,deviceName,profileName,browser,transition,source",
    );
    expect(csv).toContain(`"Hello, ""world""\nnext"`);
    expect(csv).toContain(",'+1 -2 @x,");
  });

  test("streams every row across internal pages exactly once", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    await env.send(key, [ev.sessionStart("s1", T0)]);
    for (let batch = 0; batch < 3; batch++) {
      await env.send(
        key,
        Array.from({ length: 450 }, (_, i) =>
          // Equal start times across rows exercise the (started_at, id) tie-break.
          ev.visit(
            `v${batch}-${i}`,
            T0 + Math.floor((batch * 450 + i) / 3),
            `https://x.com/${batch}/${i}`,
          ),
        ),
      );
    }
    const s = env.session(user.id);
    const rows = (await (await s.get("/api/v1/visits/export")).json()) as { url: string }[];
    expect(rows.length).toBe(1350);
    expect(new Set(rows.map((r) => r.url)).size).toBe(1350);
    const csv = (await (await s.get("/api/v1/visits/export?format=csv")).text()).trim().split("\n");
    expect(csv.length).toBe(1351);
  });

  test("export is scoped to the user and validates the format", async () => {
    const { env } = await seeded();
    const bob = env.session(env.user("bob").user.id);
    expect(await (await bob.get("/api/v1/visits/export")).json()).toEqual([]);
    expect((await bob.get("/api/v1/visits/export?format=xml")).status).toBe(422);
  });
});

describe("open tabs", () => {
  type Tabs = {
    tracked: {
      deviceName: string;
      profileName: string;
      browser: string;
      live: boolean;
      lastSeenAt: number | null;
      windows: { windowId: number | null; tabs: { title: string; front: boolean }[] }[];
    }[];
    synced: { name: string; windows: { tabs: { url: string }[] }[] }[];
  };
  const tabs = async (s: Client) => (await (await s.get("/api/v1/tabs/open")).json()) as Tabs;

  test("per profile and window, ended visits excluded, the front tab marked", async () => {
    const { s } = await seeded();
    const t = await tabs(s);
    expect(t.tracked.map((p) => [p.deviceName, p.browser])).toEqual([
      ["Chrome on Windows 11", "chrome"],
      ["Work laptop", "edge"],
    ]);
    const chrome = t.tracked[0];
    expect(chrome?.windows.map((w) => [w.windowId, w.tabs.map((x) => [x.title, x.front])])).toEqual(
      [
        [1, [["GitHub Actions documentation", false]]],
        [2, [["React documentation", true]]],
      ],
    );
    expect(t.tracked[1]?.windows[0]?.tabs.map((x) => [x.title, x.front])).toEqual([
      ["Daily news", true],
      ["Sale 50% off", false],
    ]);
  });

  test("live within twice the sync interval, otherwise stale with the last tabs", async () => {
    const { env, s, a } = await seeded();
    env.setClock(env.now() + 10 * 60_000);
    let chrome = (await tabs(s)).tracked[0];
    expect(chrome?.live).toBe(false);
    expect(chrome?.windows.length).toBe(2);
    await env.ingest(a.apiKey, "/api/v1/ingest/config");
    chrome = (await tabs(s)).tracked[0];
    expect([chrome?.live, chrome?.lastSeenAt]).toEqual([true, env.now()]);
    env.setClock(env.now() + 120_001);
    expect((await tabs(s)).tracked[0]?.live).toBe(false);
    await env.ingest(a.apiKey, "/api/v1/ingest/profile", {
      method: "PUT",
      json: {
        detectedDeviceName: "Chrome on Windows 11",
        detectedProfileName: "Default",
        browser: "chrome",
        browserVersion: "131",
        platform: "win",
        syncIntervalMs: 300_000,
      },
    });
    expect((await tabs(s)).tracked[0]?.live).toBe(true);
  });

  test("a crashed session's tabs disappear when the next session starts; a clean end clears them", async () => {
    const { env, s, a, b } = await seeded();
    await env.send(a, [ev.sessionStart("s1b", T0 + 1_000_000)]);
    expect((await tabs(s)).tracked[0]?.windows).toEqual([]);
    await env.send(b, [ev.sessionEnd("s2", T0 + 1_000_000)]);
    expect((await tabs(s)).tracked[1]?.windows).toEqual([]);
  });

  test("other users see none of these tabs", async () => {
    const { env } = await seeded();
    expect(await tabs(env.session(env.user("bob").user.id))).toEqual({ tracked: [], synced: [] });
  });
});
