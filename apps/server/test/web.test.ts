import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { currentVersion, migrate, MIGRATIONS } from "../src/db/db.ts";
import { createLogger } from "../src/log.ts";
import { ev, ORIGIN, setup, T0 } from "./helpers.ts";

const log = createLogger("error");

describe("migrations", () => {
  const latest = MIGRATIONS.length;

  test("migrate up from empty, then to a next version keeps data", () => {
    const db = new Database(":memory:");
    migrate(db, { backupPath: null, log });
    expect(currentVersion(db)).toBe(latest);
    db.run("INSERT INTO domains (name) VALUES ('kept.com')");
    const next = {
      version: latest + 1,
      name: "add_note",
      sql: "ALTER TABLE domains ADD COLUMN note TEXT; UPDATE domains SET note = 'x';",
    };
    migrate(db, { backupPath: null, log, migrations: [...MIGRATIONS, next] });
    expect(currentVersion(db)).toBe(latest + 1);
    expect(db.query("SELECT name, note FROM domains").get()).toEqual({
      name: "kept.com",
      note: "x",
    });
  });

  test("v1 → v2 adds host icons to an existing history", () => {
    const db = new Database(":memory:");
    migrate(db, { backupPath: null, log, migrations: MIGRATIONS.slice(0, 1) });
    db.run("INSERT INTO domains (name) VALUES ('github.com')");
    db.run("INSERT INTO hosts (hostname, domain_id) VALUES ('github.com', 1)");
    db.run("INSERT INTO users (issuer, subject, created_at) VALUES ('i', 's', 0)");
    migrate(db, { backupPath: null, log, migrations: MIGRATIONS.slice(0, 2) });
    expect(currentVersion(db)).toBe(2);
    db.run(
      "INSERT INTO host_icons (user_id, host_id, url, updated_at) VALUES (1, 1, 'https://github.com/favicon.ico', 5)",
    );
    db.run("PRAGMA foreign_keys = ON");
    db.run("DELETE FROM hosts");
    expect(db.query("SELECT count(*) AS n FROM host_icons").get()).toEqual({ n: 0 });
  });

  test("v2 → v3 adds server settings that keep history forever", () => {
    const db = new Database(":memory:");
    migrate(db, { backupPath: null, log, migrations: MIGRATIONS.slice(0, 2) });
    migrate(db, { backupPath: null, log, migrations: MIGRATIONS.slice(0, 3) });
    expect(currentVersion(db)).toBe(3);
    expect(db.query("SELECT * FROM server_settings").all()).toEqual([
      { id: 1, retention_days: null, retention_ran_at: null, retention_deleted: null },
    ]);
    expect(() => db.run("INSERT INTO server_settings (id) VALUES (2)")).toThrow();
    expect(() => db.run("UPDATE server_settings SET retention_days = 0")).toThrow();
  });

  test("a failing migration rolls back completely", () => {
    const db = new Database(":memory:");
    migrate(db, { backupPath: null, log });
    const bad = {
      version: latest + 1,
      name: "bad",
      sql: "CREATE TABLE t (x); INSERT INTO nope VALUES (1);",
    };
    expect(() =>
      migrate(db, { backupPath: null, log, migrations: [...MIGRATIONS, bad] }),
    ).toThrow();
    expect(currentVersion(db)).toBe(latest);
    expect(db.query("SELECT name FROM sqlite_master WHERE name = 't'").get()).toBeNull();
  });
});

describe("web sessions", () => {
  test("unsafe requests need Origin and the CSRF token", async () => {
    const env = setup();
    const { user } = env.user();
    const s = env.session(user.id);
    const cookie = `__Host-hb_session=${s.token}`;
    const put = (headers: Record<string, string>) =>
      env.request("/api/v1/categories", {
        method: "POST",
        headers: { cookie, ...headers },
        json: { name: "News", color: "#112233" },
      });
    expect((await put({ origin: "https://evil.test", "x-csrf-token": s.csrfToken })).status).toBe(
      403,
    );
    expect((await put({ origin: ORIGIN })).status).toBe(403);
    expect((await put({ origin: ORIGIN, "x-csrf-token": s.csrfToken })).status).toBe(200);
    expect((await env.request("/api/v1/visits")).status).toBe(401);
  });

  test("auth/join creates a sync-code session; OIDC-only actions refuse it", async () => {
    const env = setup();
    const { syncCode } = env.user();
    const res = await env.request("/api/v1/auth/join", {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "user-agent": "Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile",
      },
      json: { syncCode },
    });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    const token = /__Host-hb_session=([^;]+)/.exec(setCookie)?.[1];
    const me = await env.request("/api/v1/auth/me", {
      headers: { cookie: `__Host-hb_session=${token}` },
    });
    const body = (await me.json()) as {
      authMethod: string;
      csrfToken: string;
      freshLogin: boolean;
    };
    expect(body).toMatchObject({ authMethod: "sync_code", freshLogin: false });
    const headers = {
      cookie: `__Host-hb_session=${token}`,
      origin: ORIGIN,
      "x-csrf-token": body.csrfToken,
    };
    expect((await env.request("/api/v1/visits", { headers })).status).toBe(200);
    for (const [method, path, json] of [
      ["GET", "/api/v1/sync-code", undefined],
      ["POST", "/api/v1/sync-code/reset", { signOutEverything: false }],
      ["POST", "/api/v1/data/purge", { scope: "all" }],
      ["GET", "/api/v1/data/export", undefined],
      ["DELETE", "/api/v1/devices/1", undefined],
    ] as const) {
      const r = await env.request(path, { method, headers, json });
      expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([
        403,
        "fresh_login_required",
      ]);
    }
    const label = env.db.query<{ label: string }, []>("SELECT label FROM sessions").get();
    expect(label?.label).toBe("Chrome on Android");
  });

  test("auth/join enforces Origin and rejects wrong codes", async () => {
    const env = setup();
    const { syncCode } = env.user();
    expect(
      (await env.request("/api/v1/auth/join", { method: "POST", json: { syncCode } })).status,
    ).toBe(403);
    expect(
      (
        await env.request("/api/v1/auth/join", {
          method: "POST",
          headers: { origin: ORIGIN },
          json: { syncCode: "X" },
        })
      ).status,
    ).toBe(401);
  });

  test("stale OIDC logins must re-authenticate for OIDC-only actions", async () => {
    const env = setup();
    const { user } = env.user();
    const s = env.session(user.id, "oidc", T0 - 3_600_000);
    expect((await s.get("/api/v1/sync-code")).status).toBe(403);
    const fresh = env.session(user.id, "oidc");
    const code = (await (await fresh.get("/api/v1/sync-code")).json()) as {
      code: string;
      joinUrl: string;
    };
    expect(code.joinUrl).toBe(`${ORIGIN}/join#${code.code}`);
  });
});

describe("history", () => {
  async function seeded() {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    await env.send(key, [
      ev.sessionStart("s1", T0),
      ev.visit("v1", T0, "https://github.com/org/repo/pull/12", { title: "Fix TypeScript build" }),
      ev.visit("v2", T0 + 60_000, "https://docs.github.com/en/actions", {
        title: "GitHub Actions documentation",
      }),
      ev.visit("v3", T0 + 120_000, "https://react.dev/learn", {
        title: "React documentation",
        transition: "typed",
      }),
      ev.visit("v4", T0 + 180_000, "https://example.org/", { title: "Example" }),
      ev.interval(T0, T0 + 60_000, "active", "v1"),
      ev.interval(T0 + 120_000, T0 + 500_000, "active", "v3"),
    ]);
    return { env, key, s: env.session(user.id) };
  }
  const titles = async (s: Awaited<ReturnType<typeof seeded>>["s"], q: string) => {
    const r = await s.get(`/api/v1/visits?q=${encodeURIComponent(q)}`);
    const body = (await r.json()) as { items: { title: string }[] };
    return body.items.map((i) => i.title);
  };

  test("full-text search, keys and exclusions", async () => {
    const { s } = await seeded();
    expect(await titles(s, "documentation")).toEqual([
      "React documentation",
      "GitHub Actions documentation",
    ]);
    expect(await titles(s, "domain:github.com")).toEqual([
      "GitHub Actions documentation",
      "Fix TypeScript build",
    ]);
    expect(await titles(s, "site:github.com -host:docs.github.com")).toEqual([
      "Fix TypeScript build",
    ]);
    expect(await titles(s, "url:/pull/")).toEqual(["Fix TypeScript build"]);
    expect(await titles(s, "title:typescript")).toEqual(["Fix TypeScript build"]);
    expect(await titles(s, "duration:>300s")).toEqual(["React documentation"]);
    expect(await titles(s, "type:typed")).toEqual(["React documentation"]);
    expect(await titles(s, 'device:"chrome on" and react')).toEqual(["React documentation"]);
    expect(await titles(s, "react documentation")).toEqual(["React documentation"]);
    expect(await titles(s, "domain:react.dev domain:example.org")).toEqual([
      "Example",
      "React documentation",
    ]);
    expect(await titles(s, "ex")).toEqual(["Example"]);
    const bad = await s.get("/api/v1/visits?q=after:nope");
    expect(bad.status).toBe(400);
  });

  test("defaults to newest first when no sort parameters are given (Elysia enum defaults)", async () => {
    const { s } = await seeded();
    expect(await titles(s, "")).toEqual([
      "Example",
      "React documentation",
      "GitHub Actions documentation",
      "Fix TypeScript build",
    ]);
  });

  test("cursor pagination returns every row exactly once in any sort", async () => {
    const { s } = await seeded();
    for (const sort of ["time", "active", "title", "domain"]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const res = await s.get(
          `/api/v1/visits?limit=1&sort=${sort}${cursor ? `&cursor=${cursor}` : ""}`,
        );
        const body = (await res.json()) as {
          items: { title: string }[];
          nextCursor: string | null;
        };
        seen.push(...body.items.map((i) => i.title));
        cursor = body.nextCursor;
      } while (cursor);
      expect(new Set(seen).size).toBe(4);
      expect(seen.length).toBe(4);
    }
  });

  test("renaming a device applies to existing visits and old names still match", async () => {
    const { env, s } = await seeded();
    const id = env.db.query<{ id: number }, []>("SELECT id FROM devices").get()?.id;
    expect((await s.send("PUT", `/api/v1/devices/${id}`, { name: "Work laptop" })).status).toBe(
      200,
    );
    const res = (await (
      await s.get(`/api/v1/visits?q=${encodeURIComponent('device:"Chrome on Windows"')}`)
    ).json()) as { items: { deviceName: string }[] };
    expect(res.items.length).toBe(4);
    expect(res.items[0]?.deviceName).toBe("Work laptop");
  });

  test("CSV export neutralizes formulas", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    await env.send(key, [
      ev.sessionStart("s1", T0),
      ev.visit("v1", T0, "https://a.com/", { title: "=HYPERLINK(1)" }),
    ]);
    const csv = await (await env.session(user.id).get("/api/v1/visits/export?format=csv")).text();
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv.split("\n")[1]).toStartWith("2026-06-01T08:00:00.000Z");
  });

  test("users can't see each other's history", async () => {
    const { env } = await seeded();
    const bob = env.user("bob");
    const s = env.session(bob.user.id);
    expect(await titles(s, "")).toEqual([]);
    const id = env.db.query<{ id: number }, []>("SELECT id FROM visits LIMIT 1").get()?.id;
    expect((await s.get(`/api/v1/visits/${id}`)).status).toBe(404);
    expect(await (await s.send("DELETE", "/api/v1/visits", { ids: [id] })).json()).toEqual({
      deleted: 0,
    });
  });

  test("summary: open tabs never inflate active time", async () => {
    const { s } = await seeded();
    const sum = (await (
      await s.get(`/api/v1/stats/summary?from=${T0 - 1000}&to=${T0 + 3_600_000}`)
    ).json()) as Record<string, number | null>;
    // Both intervals are within the 30-minute session gap: one activity session.
    expect(sum).toMatchObject({
      visits: 4,
      uniqueDomains: 3,
      activeMs: 440_000,
      measuredVisits: 4,
      sessions: 1,
      openTabMs: null,
    });
  });

  test("stats: top sites by host, top domains with categories", async () => {
    const { s } = await seeded();
    const range = `from=${T0 - 1000}&to=${T0 + 3_600_000}`;
    const sites = (await (await s.get(`/api/v1/stats/top-hosts?${range}&by=active`)).json()) as {
      items: { host: string; visits: number; activeMs: number | null; faviconUrl: string | null }[];
    };
    expect(sites.items[0]).toEqual({
      host: "react.dev",
      visits: 1,
      activeMs: 380_000,
      faviconUrl: null,
    });
    const domains = (await (await s.get(`/api/v1/stats/top-domains?${range}`)).json()) as {
      items: { domain: string; category: string | null }[];
    };
    expect(domains.items.find((d) => d.domain === "github.com")).toMatchObject({
      visits: 2,
      category: null,
    });
  });

  test("stats: no `from` means all time, starting at the first visit", async () => {
    const { env, key, s } = await seeded();
    const old = T0 - 60 * 86_400_000;
    await env.send(key, [ev.visit("old", old, "https://old.example.com/", { title: "Old" })]);
    const all = (await (await s.get(`/api/v1/stats/summary?to=${T0 + 3_600_000}`)).json()) as {
      visits: number;
    };
    expect(all.visits).toBe(5);
  });

  test("stats: session visit counts and domain totals follow the filter and range", async () => {
    const { s } = await seeded();
    const range = `from=${T0 - 1000}&to=${T0 + 3_600_000}`;
    const sessions = (await (
      await s.get(`/api/v1/stats/sessions?${range}&q=${encodeURIComponent("domain:github.com")}`)
    ).json()) as {
      items: { visits: number; topDomains: string[] }[];
    };
    expect(sessions.items[0]).toMatchObject({ visits: 2, topDomains: ["github.com"] });
    const outside = `from=${T0 + 7_200_000}&to=${T0 + 9_000_000}`;
    const detail = (await (await s.get(`/api/v1/stats/domain/github.com?${outside}`)).json()) as {
      visits: number;
      firstVisit: number;
      topHosts: unknown[];
    };
    expect(detail).toMatchObject({ visits: 0, firstVisit: T0, topHosts: [] });
  });

  test("open tabs: live profile with its open visits", async () => {
    const { s } = await seeded();
    const tabs = (await (await s.get("/api/v1/tabs/open")).json()) as {
      tracked: { live: boolean; windows: { tabs: { front: boolean; title: string }[] }[] }[];
    };
    expect(tabs.tracked[0]?.live).toBe(true);
    expect(tabs.tracked[0]?.windows[0]?.tabs.length).toBe(4);
    expect(tabs.tracked[0]?.windows[0]?.tabs.find((t) => t.front)?.title).toBe(
      "React documentation",
    );
  });
});

describe("serving", () => {
  test("health, ready and API 404s; security headers", async () => {
    const env = setup();
    const health = await env.request("/api/health");
    expect(health.status).toBe(200);
    expect(health.headers.get("referrer-policy")).toBe("no-referrer");
    expect((await env.request("/api/ready")).status).toBe(200);
    expect((await env.request("/api/v1/nope")).status).toBe(404);
  });

  test("the OpenAPI document describes request schemas", async () => {
    const env = setup();
    const { user } = env.user();
    const doc = (await (await env.session(user.id).get("/api/docs/json")).json()) as {
      paths: Record<string, Record<string, { parameters?: { name: string; schema: unknown }[] }>>;
    };
    const sort = doc.paths["/api/v1/visits"]?.get?.parameters?.find((p) => p.name === "sort");
    expect(sort?.schema).toMatchObject({
      enum: expect.arrayContaining(["time", "title"]),
      default: "time",
    });
  });
});
