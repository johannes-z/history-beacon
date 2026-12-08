import { describe, expect, test } from "bun:test";
import { DEFAULT_PREFERENCES } from "@hb/shared/preferences";
import { PURGE_BATCH } from "../src/data/purge.ts";
import { getRetention, runRetention, scheduleRetention } from "../src/data/retention.ts";
import type { Fields, Logger } from "../src/log.ts";
import { DAY, ev, setup, type Client } from "./helpers.ts";

type Retention = {
  days: number | null;
  lastRun: { at: number; deleted: number } | null;
  deleted?: number;
};

async function seeded() {
  const env = setup();
  const now = env.now();
  const alice = env.user("alice");
  const key = await env.join(alice.syncCode);
  const oldAt = now - 400 * DAY;
  await env.send(key, [
    ev.sessionStart("s1", oldAt),
    ev.visit("old", oldAt, "https://old-site.example/page"),
    ev.title("old", oldAt + 500, "Renamed old page"),
    ev.favicon("old", oldAt + 600, "https://old-site.example/icon.png"),
    ev.interval(oldAt, oldAt + 1000, "active", "old"),
    ev.gap(oldAt + 2000, oldAt + 3000),
    ev.visit("recent", now - DAY, "https://kept.example/"),
    ev.favicon("recent", now - DAY + 100, "https://kept.example/icon.png"),
    ev.interval(now - DAY, now - DAY + 1000, "active", "recent"),
  ]);
  const bob = env.user("bob");
  const bobKey = await env.join(bob.syncCode);
  await env.send(bobKey, [
    ev.sessionStart("s1", oldAt),
    ev.visit("bob-old", oldAt, "https://kept.example/bob"),
    ev.favicon("bob-old", oldAt + 100, "https://kept.example/bob.png"),
  ]);
  const root = env.user("root", true);
  return {
    env,
    now,
    key,
    alice: alice.user,
    bob: bob.user,
    adminId: root.user.id,
    admin: env.session(root.user.id),
    user: env.session(alice.user.id),
  };
}

const clientIds = (env: ReturnType<typeof setup>) =>
  env.db
    .query<{ client_id: string }, []>("SELECT client_id FROM visits ORDER BY started_at, client_id")
    .all()
    .map((r) => r.client_id);

const retention = async (c: Client) =>
  (await (await c.get("/api/v1/admin/retention")).json()) as Retention;

const put = (c: Client, days: unknown) => c.send("PUT", "/api/v1/admin/retention", { days });

function recordingLogger() {
  const lines: { level: string; msg: string; fields?: Fields }[] = [];
  const at =
    (level: string) =>
    (msg: string, fields?: Fields): void => {
      lines.push({ level, msg, fields });
    };
  const log: Logger = {
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
  };
  return { log, lines };
}

describe("server retention", () => {
  test("defaults to forever, which deletes nothing", async () => {
    const { env, admin } = await seeded();
    expect(await retention(admin)).toEqual({ days: null, lastRun: null });
    expect(runRetention(env.db, env.now() + 3650 * DAY)).toBe(0);
    expect(clientIds(env)).toEqual(["bob-old", "old", "recent"]);
    expect((await retention(admin)).lastRun).toEqual({ at: env.now() + 3650 * DAY, deleted: 0 });
  });

  test("keeps a visit at the cutoff and deletes the one just before it", async () => {
    const env = setup();
    const now = env.now();
    const cutoff = now - 30 * DAY;
    const { user, syncCode } = env.user();
    await env.send(await env.join(syncCode), [
      ev.sessionStart("s1", cutoff - 1),
      ev.visit("before", cutoff - 1, "https://a.example/1"),
      ev.visit("at", cutoff, "https://a.example/2"),
    ]);
    const admin = env.session(env.user("root", true).user.id);
    const preview = await admin.send("POST", "/api/v1/admin/retention/preview", { days: 30 });
    expect(await preview.json()).toEqual({ cutoff, visits: 1 });
    expect(await (await put(admin, 30)).json()).toEqual({
      days: 30,
      lastRun: { at: now, deleted: 1 },
      deleted: 1,
    });
    expect(
      env.db
        .query<{ client_id: string }, [number]>("SELECT client_id FROM visits WHERE user_id = ?")
        .all(user.id),
    ).toEqual([{ client_id: "at" }]);
  });

  test("shortening deletes old visits of every user with their dependent rows at once", async () => {
    const { env, now, key, admin, alice, bob } = await seeded();
    expect(env.count("host_icons")).toBe(3);
    expect(
      env.db.query("SELECT count(*) AS n FROM host_icons WHERE user_id = ?").get(bob.id),
    ).toEqual({ n: 1 });
    const preview = await admin.send("POST", "/api/v1/admin/retention/preview", { days: 365 });
    expect(await preview.json()).toEqual({ cutoff: now - 365 * DAY, visits: 2 });

    const saved = await put(admin, 365);
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as Retention).deleted).toBe(2);
    expect(clientIds(env)).toEqual(["recent"]);
    const left = (sql: string) => env.db.query<{ n: number }, []>(sql).get()?.n;
    expect(left("SELECT count(*) AS n FROM activity_intervals")).toBe(1);
    expect(left("SELECT count(*) AS n FROM gaps")).toBe(0);
    expect(
      left(
        "SELECT count(*) AS n FROM title_snapshots ts JOIN visits v ON v.id = ts.visit_id WHERE v.client_id = 'recent'",
      ),
    ).toBe(1);
    expect(left("SELECT count(*) AS n FROM title_snapshots")).toBe(1);
    expect(left("SELECT count(*) AS n FROM titles WHERE text = 'Renamed old page'")).toBe(0);
    expect(left("SELECT count(*) AS n FROM urls WHERE url LIKE 'https://old-site.example/%'")).toBe(
      0,
    );
    expect(left("SELECT count(*) AS n FROM hosts WHERE hostname = 'old-site.example'")).toBe(0);
    expect(left("SELECT count(*) AS n FROM domains WHERE name = 'old-site.example'")).toBe(0);
    // Bob's old visit was his last one to kept.example; Alice's recent visit keeps her icon of it.
    expect(
      env.db
        .query<{ user_id: number; url: string }, []>("SELECT user_id, url FROM host_icons")
        .all(),
    ).toEqual([{ user_id: alice.id, url: "https://kept.example/icon.png" }]);
    // A queued copy of a deleted visit is not stored again.
    const again = await env.send(key, [
      ev.visit("old", now - 400 * DAY, "https://old-site.example/page"),
    ]);
    expect(again.results[0]?.status).toBe("duplicate");
  });

  test("a longer period saves without deleting; the hourly run applies it later", async () => {
    const { env, admin } = await seeded();
    await put(admin, 30);
    expect(clientIds(env)).toEqual(["recent"]);
    const longer = (await (await put(admin, 1825)).json()) as Retention;
    expect(longer).toMatchObject({ days: 1825, deleted: 0 });
    expect(longer.lastRun).toEqual({ at: env.now(), deleted: 2 });
    expect(await retention(admin)).toMatchObject({ days: 1825 });
    expect((await (await put(admin, null)).json()) as Retention).toMatchObject({
      days: null,
      deleted: 0,
    });
  });

  test("the shorter of the server's and the user's period applies", async () => {
    const { env, user, admin, alice, bob } = await seeded();
    await user.send("PUT", "/api/v1/preferences", { ...DEFAULT_PREFERENCES, retentionDays: 30 });
    await put(admin, 1825);
    expect(
      env.db
        .query<{ user_id: number; client_id: string }, []>(
          "SELECT user_id, client_id FROM visits ORDER BY user_id, client_id",
        )
        .all(),
    ).toEqual([
      { user_id: alice.id, client_id: "recent" },
      { user_id: bob.id, client_id: "bob-old" },
    ]);
  });

  test("only admins with a fresh login can read, preview or change it", async () => {
    const { env, user, admin, adminId } = await seeded();
    for (const res of [
      await user.get("/api/v1/admin/retention"),
      await put(user, 30),
      await user.send("POST", "/api/v1/admin/retention/preview", { days: 30 }),
    ]) {
      expect([res.status, await res.json()]).toEqual([403, { code: "forbidden" }]);
    }
    const stale = env.session(adminId, "oidc", env.now() - DAY);
    expect((await put(stale, 30)).status).toBe(403);
    expect(await retention(admin)).toEqual({ days: null, lastRun: null });
    expect(clientIds(env)).toEqual(["bob-old", "old", "recent"]);
  });

  test("accepts only the offered periods", async () => {
    const { env, admin } = await seeded();
    for (const days of [45, 0, -30, "forever", "30", 365.5, undefined]) {
      expect([days, (await put(admin, days)).status]).toEqual([days, 422]);
    }
    for (const days of [null, 45, undefined]) {
      const res = await admin.send("POST", "/api/v1/admin/retention/preview", { days });
      expect([days, res.status]).toEqual([days, 422]);
    }
    expect(await retention(admin)).toEqual({ days: null, lastRun: null });
    expect(clientIds(env)).toHaveLength(3);
  });

  test("deletes in batches until everything past the cutoff is gone", async () => {
    const env = setup();
    const now = env.now();
    const { syncCode } = env.user();
    const key = await env.join(syncCode);
    await env.send(key, [ev.sessionStart("s1", now - 100 * DAY)]);
    const total = PURGE_BATCH + 5;
    for (let start = 0; start < total; start += 400) {
      await env.send(
        key,
        Array.from({ length: Math.min(400, total - start) }, (_, i) =>
          ev.visit(`v${start + i}`, now - 100 * DAY + start + i, `https://x.example/${start + i}`),
        ),
      );
    }
    env.db.run("UPDATE server_settings SET retention_days = 90");
    expect(runRetention(env.db, now)).toBe(total);
    expect(env.count("visits")).toBe(0);
    expect(env.count("urls")).toBe(0);
    expect(
      env.db
        .query<{ n: number }, []>("SELECT count(*) AS n FROM tombstones WHERE client_id LIKE 'v%'")
        .get()?.n,
    ).toBe(total);
  });

  test("the schedule runs at once and then on every interval, logging what it pruned", async () => {
    const { env, now } = await seeded();
    env.db.run("UPDATE server_settings SET retention_days = 365");
    const { log, lines } = recordingLogger();
    const stop = scheduleRetention({ ...env.ctx, log }, 20);
    try {
      expect(clientIds(env)).toEqual(["recent"]);
      expect(lines).toContainEqual({
        level: "info",
        msg: "retention applied",
        fields: { deletedVisits: 2 },
      });
      env.setClock(now + 366 * DAY);
      await Bun.sleep(100);
      expect(clientIds(env)).toEqual([]);
      expect(
        lines.filter((l) => l.msg === "retention applied").map((l) => l.fields),
      ).toContainEqual({ deletedVisits: 1 });
      expect(getRetention(env.db).lastRun?.at).toBe(now + 366 * DAY);
    } finally {
      stop();
    }
  });
});
