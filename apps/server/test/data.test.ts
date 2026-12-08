import { describe, expect, test } from "bun:test";
import { DEFAULT_PREFERENCES } from "@hb/shared/preferences";
import { runRetention } from "../src/data/retention.ts";
import { DAY, ev, setup, T0, type Client } from "./helpers.ts";

async function seeded() {
  const env = setup();
  const { user, syncCode } = env.user();
  const key = await env.join(syncCode);
  await env.send(key, [
    ev.sessionStart("s1", T0 - 10 * DAY),
    ev.visit("old", T0 - 10 * DAY, "https://a.com/old"),
    ev.interval(T0 - 10 * DAY, T0 - 10 * DAY + 1000, "active", "old"),
    ev.gap(T0 - 10 * DAY + 2000, T0 - 10 * DAY + 3000),
    ev.visit("a", T0, "https://a.com/new"),
    ev.visit("b", T0 + 1000, "https://b.com/"),
    ev.interval(T0, T0 + 1000, "active", "a"),
    ev.interval(T0 + 1000, T0 + 2000, "active", "b"),
  ]);
  const bob = env.user("bob");
  const bobKey = await env.join(bob.syncCode);
  await env.send(bobKey, [ev.sessionStart("s1", T0), ev.visit("x", T0, "https://a.com/bob")]);
  return { env, key, user, s: env.session(user.id), bob, bobSession: env.session(bob.user.id) };
}

const clientIds = (env: ReturnType<typeof setup>, userId: number) =>
  env.db
    .query<{ client_id: string }, [number]>(
      "SELECT client_id FROM visits WHERE user_id = ? ORDER BY started_at",
    )
    .all(userId)
    .map((r) => r.client_id);

describe("full export", () => {
  test("NDJSON with preferences, visits, intervals and gaps of this user only", async () => {
    const { s } = await seeded();
    const res = await s.get("/api/v1/data/export");
    expect(res.headers.get("content-type")).toBe("application/x-ndjson");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="history-export.ndjson"',
    );
    const lines = (await res.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; data: Record<string, unknown> });
    expect(lines.map((l) => l.type)).toEqual([
      "preferences",
      "visits",
      "visits",
      "visits",
      "intervals",
      "intervals",
      "intervals",
      "gaps",
    ]);
    expect(lines[0]?.data).toEqual(DEFAULT_PREFERENCES);
    expect(lines[1]?.data).toMatchObject({
      clientId: "old",
      url: "https://a.com/old",
      startedAt: new Date(T0 - 10 * DAY).toISOString(),
      endedAt: null,
      activeMs: 1000,
    });
    expect(lines[4]?.data).toMatchObject({ state: "active", visitClientId: "old" });
    expect(lines[7]?.data).toMatchObject({ cause: "sleep" });
    expect(lines.some((l) => l.data.url === "https://a.com/bob")).toBe(false);
  });

  test("streams more than one internal page", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    await env.send(key, [ev.sessionStart("s1", T0)]);
    for (let b = 0; b < 3; b++) {
      await env.send(
        key,
        Array.from({ length: 400 }, (_, i) =>
          ev.visit(`v${b}-${i}`, T0 + b * 400 + i, `https://x.com/${b}/${i}`),
        ),
      );
    }
    const text = await (await env.session(user.id).get("/api/v1/data/export")).text();
    const visits = text
      .trim()
      .split("\n")
      .filter((l) => l.startsWith('{"type":"visits"'));
    expect(visits.length).toBe(1200);
  });

  test("needs a fresh OIDC login", async () => {
    const { env, user } = await seeded();
    const stale = env.session(user.id, "oidc", T0 - DAY);
    expect((await stale.get("/api/v1/data/export")).status).toBe(403);
  });
});

describe("purge", () => {
  test("range: deletes visits, intervals and gaps in the range and blocks re-delivery", async () => {
    const { env, s, key, user, bob } = await seeded();
    const r = await s.send("POST", "/api/v1/data/purge", {
      scope: "range",
      from: T0 - 11 * DAY,
      to: T0 - 9 * DAY,
    });
    expect(await r.json()).toEqual({ deleted: 1 });
    expect(clientIds(env, user.id)).toEqual(["a", "b"]);
    expect(env.db.query("SELECT count(*) AS c FROM gaps WHERE user_id = ?").get(user.id)).toEqual({
      c: 0,
    });
    // Queued events timed inside the range and created before the purge can't come back, under any id.
    const again = await env.send(key, [
      ev.visit("old", T0 - 10 * DAY, "https://a.com/old"),
      ev.visit("old-2", T0 - 10 * DAY + 5, "https://c.com/"),
      ev.interval(T0 - 10 * DAY + 10_000, T0 - 10 * DAY + 20_000, "active"),
    ]);
    expect(again.results.map((x) => x.status)).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect(clientIds(env, bob.user.id)).toEqual(["x"]);
  });

  test("domain: only that registrable domain, and only for this user", async () => {
    const { env, s, key, user, bob } = await seeded();
    const r = await s.send("POST", "/api/v1/data/purge", { scope: "domain", domain: "A.com" });
    expect(await r.json()).toEqual({ deleted: 2 });
    expect(clientIds(env, user.id)).toEqual(["b"]);
    expect(clientIds(env, bob.user.id)).toEqual(["x"]);
    // Intervals of other domains survive a domain purge.
    expect(
      env.db.query("SELECT count(*) AS c FROM activity_intervals WHERE user_id = ?").get(user.id),
    ).toEqual({ c: 1 });
    const again = await env.send(key, [
      ev.visit("a2", T0 + 5000, "https://www.a.com/x"),
      ev.visit("b2", T0 + 6000, "https://b.com/x"),
    ]);
    expect(again.results.map((x) => x.status)).toEqual(["duplicate", "accepted"]);
    expect(
      await (
        await s.send("POST", "/api/v1/data/purge", { scope: "domain", domain: "nope.example" })
      ).json(),
    ).toEqual({ deleted: 0 });
  });

  test("all: everything of this user; new events after the purge are accepted", async () => {
    const { env, s, key, user, bob } = await seeded();
    expect(await (await s.send("POST", "/api/v1/data/purge", { scope: "all" })).json()).toEqual({
      deleted: 3,
    });
    expect(clientIds(env, user.id)).toEqual([]);
    expect(clientIds(env, bob.user.id)).toEqual(["x"]);
    env.setClock(env.now() + 60_000);
    const later = await env.send(key, [ev.visit("new", env.now(), "https://a.com/new")]);
    expect(later.results[0]?.status).toBe("accepted");
  });

  test("needs a fresh login; the body is validated", async () => {
    const { env, s, user } = await seeded();
    const stale = env.session(user.id, "oidc", T0 - DAY);
    expect((await stale.send("POST", "/api/v1/data/purge", { scope: "all" })).status).toBe(403);
    expect((await s.send("POST", "/api/v1/data/purge", { scope: "everything" })).status).toBe(422);
    expect(env.count("visits")).toBe(4);
  });

  test("a body that doesn't say what to delete deletes nothing", async () => {
    const { env, s } = await seeded();
    for (const body of [
      {},
      { scope: "range" },
      { scope: "domain" },
      { scope: "domain", domain: "" },
    ])
      expect((await s.send("POST", "/api/v1/data/purge", body)).status).toBe(422);
    expect(env.count("visits")).toBe(4);
  });
});

describe("retention", () => {
  test("deletes visits older than each user's retention and prunes bookkeeping", async () => {
    const { env, s, user, bob } = await seeded();
    await s.send("PUT", "/api/v1/preferences", { ...DEFAULT_PREFERENCES, retentionDays: 5 });
    const now = env.now();
    env.db.run(
      `INSERT INTO tombstones (profile_id, client_id, deleted_at) VALUES (1, 'ancient', ${now - 121 * DAY}), (1, 'recent', ${now - DAY})`,
    );
    env.db.run(
      `INSERT INTO ingest_batches (profile_id, received_at, sent_at, clock_offset_ms, accepted, duplicate, rejected, deferred) VALUES (1, ${now - 31 * DAY}, 0, 0, 0, 0, 0, 0)`,
    );
    const batches = env.count("ingest_batches");
    expect(runRetention(env.db, now)).toBe(1);
    expect(clientIds(env, user.id)).toEqual(["a", "b"]);
    expect(clientIds(env, bob.user.id)).toEqual(["x"]);
    expect(
      env.db
        .query("SELECT client_id FROM tombstones WHERE client_id IN ('ancient', 'recent')")
        .all(),
    ).toEqual([{ client_id: "recent" }]);
    expect(env.count("ingest_batches")).toBe(batches - 1);
    expect(
      env.db.query("SELECT count(*) AS c FROM urls WHERE url = 'https://a.com/old'").get(),
    ).toEqual({ c: 0 });
    expect(runRetention(env.db, now)).toBe(0);
  });

  test("no retention period keeps everything", async () => {
    const { env } = await seeded();
    expect(runRetention(env.db, env.now() + 3650 * DAY)).toBe(0);
    expect(env.count("visits")).toBe(4);
  });
});

describe("ingest diagnostics", () => {
  test("per tracked profile batch counters, last offset and last error", async () => {
    const { env, s, key } = await seeded();
    await env.send(key, [ev.visit("bad", T0, "ftp://x/")], env.now() - 300_000);
    const { profiles } = (await (await s.get("/api/v1/diagnostics/ingest")).json()) as {
      profiles: Record<string, unknown>[];
    };
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({
      profileName: "Default",
      deviceName: "Chrome on Windows 11",
      batches: 2,
      accepted: 8,
      rejected: 1,
      duplicate: 0,
      deferred: 0,
      lastBatchAt: env.now(),
      lastOffsetMs: 300_000,
      lastError: "invalid_url",
    });
  });
});

describe("admin", () => {
  async function withAdmin() {
    const ctx = await seeded();
    const admin = ctx.env.user("root", true);
    return { ...ctx, admin, adminSession: ctx.env.session(admin.user.id) };
  }
  type Users = {
    items: {
      id: number;
      subject: string;
      isAdmin: number;
      disabledAt: number | null;
      devices: number;
    }[];
  };
  const users = async (c: Client) => (await (await c.get("/api/v1/admin/users")).json()) as Users;

  test("only admins with a fresh login", async () => {
    const { env, s, admin } = await withAdmin();
    const res = await s.get("/api/v1/admin/users");
    expect([res.status, await res.json()]).toEqual([403, { code: "forbidden" }]);
    const stale = env.session(admin.user.id, "oidc", T0 - DAY);
    const r2 = await stale.get("/api/v1/admin/users");
    expect([r2.status, await r2.json()]).toEqual([403, { code: "fresh_login_required" }]);
    const { session } = await env.joinSession(admin.syncCode);
    expect((await session?.get("/api/v1/admin/users"))?.status).toBe(403);
  });

  test("lists users with device counts", async () => {
    const { adminSession } = await withAdmin();
    expect((await users(adminSession)).items.map((u) => [u.subject, u.isAdmin, u.devices])).toEqual(
      [
        ["alice", 0, 1],
        ["bob", 0, 1],
        ["root", 1, 0],
      ],
    );
  });

  test("disabling revokes sync code, keys and sessions; enabling and a new login restore access", async () => {
    const { env, s, key, user, adminSession, admin } = await withAdmin();
    const syncCode = (await (await s.get("/api/v1/sync-code")).json()) as { code: string };
    const { session: phone } = await env.joinSession(syncCode.code);
    expect((await adminSession.send("POST", `/api/v1/admin/users/${user.id}/disable`)).status).toBe(
      200,
    );
    expect((await s.get("/api/v1/auth/me")).status).toBe(401);
    expect((await phone?.get("/api/v1/auth/me"))?.status).toBe(401);
    expect((await env.ingest(key.apiKey, "/api/v1/ingest/hello")).status).toBe(401);
    expect((await env.join(syncCode.code)).status).toBe(401);
    expect((await users(adminSession)).items.find((u) => u.id === user.id)?.disabledAt).toBe(
      env.now(),
    );
    const self = await adminSession.send("POST", `/api/v1/admin/users/${admin.user.id}/disable`);
    expect([self.status, await self.json()]).toEqual([409, { code: "cannot_disable_self" }]);

    expect((await adminSession.send("POST", `/api/v1/admin/users/${user.id}/enable`)).status).toBe(
      200,
    );
    // The old code stays invalid; the next login issues a new one.
    expect((await env.join(syncCode.code)).status).toBe(401);
    const relogin = env.user("alice");
    expect(relogin.syncCode).not.toBe(syncCode.code);
    expect((await env.join(relogin.syncCode)).status).toBe(200);
  });

  test("deleting a user removes all of their data", async () => {
    const { env, adminSession, user, admin, bob } = await withAdmin();
    expect((await adminSession.send("DELETE", `/api/v1/admin/users/${user.id}`)).status).toBe(200);
    expect((await adminSession.send("DELETE", `/api/v1/admin/users/${user.id}`)).status).toBe(404);
    const self = await adminSession.send("DELETE", `/api/v1/admin/users/${admin.user.id}`);
    expect([self.status, await self.json()]).toEqual([409, { code: "cannot_delete_self" }]);
    expect(clientIds(env, bob.user.id)).toEqual(["x"]);
    for (const table of [
      "visits",
      "browser_profiles",
      "devices",
      "api_keys",
      "sessions",
      "sync_codes",
      "preferences",
    ]) {
      const n = env.db
        .query<{ c: number }, [number]>(`SELECT count(*) AS c FROM ${table} WHERE user_id = ?`)
        .get(user.id)?.c;
      expect([table, n]).toEqual([table, 0]);
    }
    expect(
      env.db.query("SELECT count(*) AS c FROM urls WHERE url LIKE 'https://a.com/old'").get(),
    ).toEqual({ c: 0 });
  });

  test("metrics report the database size and row counts of every table", async () => {
    const { env, s, adminSession } = await withAdmin();
    expect((await s.get("/api/v1/admin/metrics")).status).toBe(403);
    const metrics = (await (await adminSession.get("/api/v1/admin/metrics")).json()) as {
      database: { sizeBytes: number; freeBytes: number; schemaVersion: number };
      runtime: { bunVersion: string };
      tables: { name: string; rows: number }[];
    };
    expect(metrics.database.sizeBytes).toBeGreaterThan(0);
    expect(metrics.database.schemaVersion).toBe(5);
    expect(metrics.runtime.bunVersion).toBe(Bun.version);
    const rows = Object.fromEntries(metrics.tables.map((t) => [t.name, t.rows]));
    const visits = env.db.query<{ c: number }, []>("SELECT count(*) AS c FROM visits").get()?.c;
    expect(rows.visits).toBe(visits ?? -1);
    expect(rows.users).toBe(3);
    // FTS index tables mirror pages; they aren't listed separately.
    expect(metrics.tables.some((t) => t.name.startsWith("pages_fts"))).toBe(false);
  });

  test("admins can't read other users' history", async () => {
    const { adminSession } = await withAdmin();
    const visits = (await (await adminSession.get("/api/v1/visits")).json()) as {
      items: unknown[];
    };
    expect(visits.items).toEqual([]);
    expect(
      (await (await adminSession.get("/api/v1/stats/summary")).json()) as { visits: number },
    ).toMatchObject({ visits: 0 });
    const exp = await (await adminSession.get("/api/v1/data/export")).text();
    expect(exp.trim().split("\n")).toHaveLength(1);
    expect(await (await adminSession.get("/api/v1/tabs/open")).json()).toEqual({
      tracked: [],
      synced: [],
    });
  });
});
