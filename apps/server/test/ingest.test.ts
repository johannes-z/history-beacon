import { describe, expect, test } from "bun:test";
import { ev, setup, T0 } from "./helpers.ts";

const visitRow = (env: ReturnType<typeof setup>, clientId: string) =>
  env.db
    .query<
      {
        foreground_ms: number | null;
        active_ms: number | null;
        ended_at: number | null;
        source: string;
        profile_id: number;
      },
      [string]
    >(
      "SELECT foreground_ms, active_ms, ended_at, source, profile_id FROM visits WHERE client_id = ?",
    )
    .get(clientId);

describe("ingestion", () => {
  test("accepts events and treats re-delivery as duplicate", async () => {
    const env = setup();
    const { syncCode } = env.user();
    const key = await env.join(syncCode);
    const events = [
      ev.sessionStart("s1", T0),
      ev.visit("v1", T0 + 1000, "https://example.com/a"),
      ev.interval(T0 + 1000, T0 + 61_000, "active", "v1"),
    ];
    const first = await env.send(key, events);
    expect(first.results.map((r) => r.status)).toEqual(["accepted", "accepted", "accepted"]);
    const second = await env.send(key, events);
    expect(second.results.map((r) => r.status)).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect(visitRow(env, "v1")).toMatchObject({ foreground_ms: 60_000, active_ms: 60_000 });
  });

  test("orders events by dependency inside a batch and defers missing parents", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const end = ev.end("v1", T0 + 5000);
    const interval = ev.interval(T0 + 1000, T0 + 5000, "active", "v1");
    const early = await env.send(key, [end, interval]);
    expect(early.results.map((r) => [r.status, r.code])).toEqual([
      ["deferred", "visit_unknown"],
      ["deferred", "visit_unknown"],
    ]);
    const late = await env.send(key, [
      end,
      interval,
      ev.visit("v1", T0 + 1000, "https://example.com/"),
      ev.sessionStart("s1", T0),
    ]);
    expect(late.results.map((r) => r.status)).toEqual([
      "accepted",
      "accepted",
      "accepted",
      "accepted",
    ]);
    expect(visitRow(env, "v1")).toMatchObject({ ended_at: T0 + 5000, active_ms: 4000 });
  });

  test("rejects invalid events individually (partial acceptance)", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const res = await env.send(key, [
      ev.sessionStart("s1", T0),
      ev.visit("ok", T0 + 1, "https://example.com/"),
      ev.visit("bad-scheme", T0 + 2, "javascript:alert(1)"),
      { type: "visit_start", eventId: "broken" } as never,
      ev.interval(T0 - 48 * 3_600_000, T0, "active"),
    ]);
    expect(res.results.map((r) => r.code ?? r.status)).toEqual([
      "accepted",
      "accepted",
      "invalid_url",
      "invalid_event",
      "interval_too_long",
    ]);
  });

  test("trims overlapping intervals so duplicates under new ids can't inflate time", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    await env.send(key, [
      ev.sessionStart("s1", T0),
      ev.visit("v1", T0, "https://a.com/"),
      ev.interval(T0, T0 + 60_000, "active", "v1"),
    ]);
    await env.send(key, [ev.interval(T0 + 30_000, T0 + 90_000, "active", "v1")]);
    await env.send(key, [ev.interval(T0 + 10_000, T0 + 20_000, "active", "v1")]);
    expect(visitRow(env, "v1")?.active_ms).toBe(90_000);
    const total = env.db
      .query<{ s: number }, []>("SELECT sum(ended_at - started_at) s FROM activity_intervals")
      .get();
    expect(total?.s).toBe(90_000);
  });

  test("shifts timestamps for clock skew beyond the tolerance, keeping durations", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const skew = 10 * 60_000; // client clock 10 minutes behind
    const now = T0 + 3_600_000;
    await env.send(
      key,
      [
        ev.sessionStart("s1", now - skew - 60_000),
        ev.visit("v1", now - skew - 60_000, "https://a.com/"),
        ev.interval(now - skew - 60_000, now - skew, "active", "v1"),
      ],
      now - skew,
    );
    const row = env.db
      .query<{ started_at: number; clock_offset_ms: number }, []>(
        "SELECT started_at, clock_offset_ms FROM visits",
      )
      .get();
    expect(row).toEqual({ started_at: now - 60_000, clock_offset_ms: skew });
    expect(visitRow(env, "v1")?.active_ms).toBe(60_000);
    const future = await env.send(key, [ev.visit("v2", now + 3_600_000, "https://a.com/")]);
    expect(future.results[0]?.code).toBe("timestamp_out_of_range");
  });

  test("isolates profiles: key A can't attach events to profile B's visits", async () => {
    const env = setup();
    const a = await env.join(env.user("alice").syncCode);
    const b = await env.join(env.user("bob").syncCode);
    await env.send(a, [ev.sessionStart("s1", T0), ev.visit("shared-id", T0, "https://a.com/")]);
    const res = await env.send(b, [ev.end("shared-id", T0 + 1000)]);
    expect(res.results[0]?.status).toBe("deferred");
    expect(visitRow(env, "shared-id")?.ended_at).toBeNull();
    const mismatch = await env.send({ apiKey: b.apiKey, installationId: a.installationId }, []);
    expect(mismatch.status).toBe(409);
  });

  test("revoked keys stop working immediately", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    expect(
      (
        await env.request("/api/v1/ingest/hello", {
          headers: { authorization: `Bearer ${key.apiKey}` },
        })
      ).status,
    ).toBe(200);
    const keyId = env.db.query<{ id: number }, []>("SELECT id FROM api_keys").get()?.id;
    const s = env.session(user.id);
    expect((await s.send("DELETE", `/api/v1/api-keys/${keyId}`)).status).toBe(200);
    expect(
      (
        await env.request("/api/v1/ingest/hello", {
          headers: { authorization: `Bearer ${key.apiKey}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (await env.request("/api/v1/ingest/hello", { headers: { authorization: "Bearer hb_nope" } }))
        .status,
    ).toBe(401);
  });

  test("an ingest key can't read history", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const res = await env.request("/api/v1/visits", {
      headers: { authorization: `Bearer ${key.apiKey}` },
    });
    expect(res.status).toBe(401);
  });

  test("deleted visits are tombstoned and don't come back on re-delivery", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    const events = [
      ev.sessionStart("s1", T0),
      ev.visit("v1", T0, "https://a.com/x"),
      ev.interval(T0, T0 + 1000, "active", "v1"),
    ];
    await env.send(key, events);
    const s = env.session(user.id);
    const id = env.db.query<{ id: number }, []>("SELECT id FROM visits").get()?.id;
    expect(await (await s.send("DELETE", "/api/v1/visits", { ids: [id] })).json()).toEqual({
      deleted: 1,
    });
    const again = await env.send(key, [...events, ev.end("v1", T0 + 2000)]);
    expect(again.results.map((r) => r.status)).toEqual([
      "duplicate",
      "duplicate",
      "duplicate",
      "duplicate",
    ]);
    expect(env.db.query("SELECT count(*) c FROM visits").get()).toEqual({ c: 0 });
    expect(env.db.query("SELECT count(*) c FROM urls").get()).toEqual({ c: 0 });
  });
});

describe("local network addresses", () => {
  const LOCAL = [
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://169.254.1.1/",
    "http://100.64.0.1/",
    "http://127.0.0.1:8080/",
    "http://[::1]/",
    "http://[fd00::1]:8443/",
    "http://[fe80::1]/",
    "http://nas.local/",
    "http://router.lan/",
    "http://db.internal/",
    "http://hub.home.arpa/",
    "http://app.localhost/",
  ];

  test("are refused by the server too while excluded, with their own reason", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const res = await env.send(key, [
      ...LOCAL.map((url, i) => ev.detached(`l${i}`, T0, url, "import")),
      ev.detached("public", T0, "http://172.32.0.1/", "import"),
    ]);
    expect(res.results.map((r) => r.code ?? r.status)).toEqual([
      ...LOCAL.map(() => "local_network"),
      "accepted",
    ]);
  });

  test("are accepted once the user allows them; synced tabs follow the same rule", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    const putTabs = () =>
      env.ingest(key.apiKey, "/api/v1/ingest/synced-tabs", {
        method: "PUT",
        json: {
          devices: [
            {
              syncName: "Pixel 9",
              lastModified: env.now(),
              windows: [
                { tabs: [{ url: "http://10.1.1.1/" }, { url: "https://public.example/" }] },
              ],
            },
          ],
        },
      });
    const tabUrls = () =>
      env.db
        .query<{ url: string }, []>(
          "SELECT u.url FROM synced_tabs s JOIN pages p ON p.id = s.page_id JOIN urls u ON u.id = p.url_id ORDER BY u.url",
        )
        .all()
        .map((r) => r.url);
    await putTabs();
    expect(tabUrls()).toEqual(["https://public.example/"]);

    env.db
      .query("INSERT OR REPLACE INTO preferences (user_id, json) VALUES (?, ?)")
      .run(user.id, JSON.stringify({ excludeLocalNetwork: false }));
    const res = await env.send(key, [ev.detached("l", T0, "http://10.0.0.1/", "import")]);
    expect(res.results[0]?.status).toBe("accepted");
    env.setClock(env.now() + 1000);
    await putTabs();
    expect(tabUrls()).toEqual(["http://10.1.1.1/", "https://public.example/"]);
  });
});

describe("synced devices", () => {
  const synced = (url: string, at: number) =>
    ev.visit(`synced:${url}:${at}`, at, url, {
      source: "synced",
      sessionId: undefined,
      tabId: undefined,
      windowId: undefined,
    });

  test("synced visit arriving after the live visit is dropped", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    await env.send(key, [ev.sessionStart("s1", T0), ev.visit("live", T0, "https://a.com/")]);
    const res = await env.send(key, [synced("https://a.com/", T0 + 1500)]);
    expect(res.results[0]?.status).toBe("duplicate");
    expect(env.db.query("SELECT count(*) c FROM visits").get()).toEqual({ c: 1 });
  });

  test("live visit arriving after the synced one replaces it, and a re-send can't return it", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const s = synced("https://a.com/", T0 + 1500);
    await env.send(key, [s]);
    expect(visitRow(env, s.visitId)?.source).toBe("synced");
    await env.send(key, [ev.sessionStart("s1", T0), ev.visit("live", T0, "https://a.com/")]);
    expect(visitRow(env, s.visitId)).toBeNull();
    expect((await env.send(key, [s])).results[0]?.status).toBe("duplicate");
  });

  test("two reporting browsers converge on one synced visit attributed to the placeholder", async () => {
    const env = setup();
    const { syncCode } = env.user();
    const chrome = await env.join(syncCode);
    const edge = await env.join(syncCode, { browser: "edge" });
    const s = synced("https://phone.example/", T0);
    await env.send(chrome, [s]);
    expect(
      (await env.send(edge, [{ ...s, eventId: crypto.randomUUID() }])).results[0]?.status,
    ).toBe("duplicate");
    const placeholder = env.db
      .query<{ kind: string; name: string }, []>(
        "SELECT d.kind, d.name FROM visits v JOIN browser_profiles p ON p.id = v.profile_id JOIN devices d ON d.id = p.device_id",
      )
      .get();
    expect(placeholder).toEqual({ kind: "synced", name: "Other synced devices" });
  });

  test("every browser and profile of a user reporting one synced visit stores it once, at its own time", async () => {
    const env = setup();
    const { syncCode } = env.user();
    const reporters = [
      await env.join(syncCode),
      await env.join(syncCode, { detectedDeviceName: "Laptop" }),
      await env.join(syncCode, { browser: "edge" }),
      await env.join(syncCode, { browser: "brave" }),
    ];
    const s = synced("https://phone.example/", T0);
    // Clocks far off from the server's shift live events, but not a time that came from the phone.
    const sentAt = [env.now(), env.now() - 600_000, env.now() + 600_000, env.now()];
    const statuses = [];
    for (const [i, key] of reporters.entries())
      statuses.push(
        (await env.send(key, [{ ...s, eventId: crypto.randomUUID() }], sentAt[i])).results[0]
          ?.status,
      );
    expect(statuses).toEqual(["accepted", "duplicate", "duplicate", "duplicate"]);
    expect(env.db.query("SELECT started_at, source FROM visits").all()).toEqual([
      { started_at: T0, source: "synced" },
    ]);
  });

  test("a deleted synced visit stays deleted whichever browser reports it again", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const chrome = await env.join(syncCode);
    const edge = await env.join(syncCode, { browser: "edge" });
    const s = synced("https://phone.example/", T0);
    await env.send(chrome, [s]);
    const { deleteVisits } = await import("../src/history/query.ts");
    const ids = env.db.query<{ id: number }, []>("SELECT id FROM visits").all();
    expect(deleteVisits(env.db, user.id, { ids: ids.map((r) => r.id) }, env.now())).toEqual(
      ids.map((r) => r.id),
    );
    for (const key of [edge, chrome])
      expect(
        (await env.send(key, [{ ...s, eventId: crypto.randomUUID() }])).results[0]?.status,
      ).toBe("duplicate");
    expect(env.count("visits")).toBe(0);
  });

  test("the database refuses a second copy of a synced visit", async () => {
    const env = setup();
    const chrome = await env.join(env.user().syncCode);
    await env.send(chrome, [synced("https://phone.example/", T0)]);
    expect(() =>
      env.db.run(
        `INSERT INTO visits (profile_id, user_id, client_id, page_id, url_id, host_id, started_at, transition, source, received_at)
         SELECT profile_id, user_id, 'other-copy', page_id, url_id, host_id, started_at, transition, source, received_at FROM visits`,
      ),
    ).toThrow(/UNIQUE/);
  });

  test("migration 4 merges synced copies reported by several browsers into the earliest row", async () => {
    const env = setup();
    const { syncCode } = env.user();
    const chrome = await env.join(syncCode);
    const edge = await env.join(syncCode, { browser: "edge" });
    await env.send(chrome, [synced("https://phone.example/", T0)]);
    await env.send(edge, [synced("https://other.example/", T0)]);
    await env.send(chrome, [
      ev.sessionStart("s1", T0),
      ev.visit("live", T0, "https://live.example/"),
    ]);
    // The state before the migration: the same synced visit stored for both browsers' placeholders.
    env.db.run("DROP INDEX visits_synced_key");
    env.db.run("DELETE FROM schema_migrations WHERE version >= 4");
    env.db.run(
      `INSERT INTO visits (profile_id, user_id, client_id, page_id, url_id, host_id, started_at, transition, source, received_at)
       SELECT (SELECT profile_id FROM visits WHERE url_id != v.url_id AND source = 'synced'), user_id, client_id,
         page_id, url_id, host_id, started_at, transition, source, received_at
       FROM visits v WHERE source = 'synced' AND client_id LIKE '%phone%'`,
    );
    env.db.run(
      `INSERT INTO title_snapshots (visit_id, title_id, observed_at, client_id)
       SELECT max(id), (SELECT title_id FROM pages LIMIT 1), 1, 'copy-title' FROM visits`,
    );
    const before = env.db
      .query<{ id: number }, []>("SELECT id FROM visits WHERE source = 'synced' ORDER BY id")
      .all();
    expect(before.length).toBe(3);

    const { migrate } = await import("../src/db/db.ts");
    const { createLogger } = await import("../src/log.ts");
    migrate(env.db, { backupPath: null, log: createLogger("error") });

    const after = env.db
      .query<{ id: number; source: string }, []>("SELECT id, source FROM visits ORDER BY id")
      .all();
    expect(after.map((r) => r.source).sort()).toEqual(["navigation", "synced", "synced"]);
    expect(after.some((r) => r.id === before[2]?.id)).toBe(false);
    expect(
      env.db
        .query<{ visit_id: number }, []>(
          "SELECT visit_id FROM title_snapshots WHERE client_id = 'copy-title'",
        )
        .get()?.visit_id,
    ).toBe(before[0]?.id);
    expect(
      env.db.query("SELECT name FROM sqlite_master WHERE name = 'visits_synced_key'").get(),
    ).toEqual({ name: "visits_synced_key" });
  });

  test("consecutive synced visits of one URL within one minute are one entry", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const res = await env.send(key, [
      synced("https://a.com/", T0 + 20_274),
      synced("https://a.com/", T0 + 28_569),
      synced("https://b.com/", T0 + 30_000),
      synced("https://a.com/", T0 + 40_510),
      synced("https://a.com/", T0 + 42_800),
      synced("https://a.com/", T0 + 60_000),
    ]);
    expect(res.results.map((r) => r.status)).toEqual([
      "accepted",
      "duplicate",
      "accepted",
      "accepted",
      "duplicate",
      "accepted",
    ]);
    // A late repeat arriving before the kept visit is a duplicate too.
    const late = await env.send(key, [synced("https://a.com/", T0 + 10_000)]);
    expect(late.results[0]?.status).toBe("duplicate");
  });

  test("migration 5 keeps the first of consecutive synced visits of one URL within one minute", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    await env.send(key, [
      synced("https://a.com/", T0 + 20_274),
      synced("https://b.com/", T0 + 30_000),
      synced("https://a.com/", T0 + 40_510),
      synced("https://a.com/", T0 + 60_000),
    ]);
    // The state before the migration: repeats stored a few seconds after a kept visit.
    env.db.run("DELETE FROM schema_migrations WHERE version >= 5");
    const repeat = synced("https://a.com/", T0 + 28_569);
    for (const [clientId, from, at] of [
      [repeat.visitId, T0 + 20_274, repeat.at],
      ["synced:repeat-2", T0 + 40_510, T0 + 42_800],
    ] as const)
      env.db
        .query(
          `INSERT INTO visits (profile_id, user_id, client_id, page_id, url_id, host_id, started_at, transition, source, received_at)
           SELECT profile_id, user_id, ?, page_id, url_id, host_id, ?, transition, source, received_at
           FROM visits WHERE started_at = ?`,
        )
        .run(clientId, at, from);
    expect(env.count("visits")).toBe(6);

    const { migrate } = await import("../src/db/db.ts");
    const { createLogger } = await import("../src/log.ts");
    migrate(env.db, { backupPath: null, log: createLogger("error") });

    expect(env.db.query("SELECT started_at FROM visits ORDER BY started_at").all()).toEqual(
      [20_274, 30_000, 40_510, 60_000].map((d) => ({ started_at: T0 + d })),
    );
    expect((await env.send(key, [repeat])).results[0]?.status).toBe("duplicate");
  });

  test("the open tabs of a synced device reported by several browsers are listed once", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const put = (apiKey: string, lastModified: number) =>
      env.ingest(apiKey, "/api/v1/ingest/synced-tabs", {
        method: "PUT",
        json: {
          devices: [
            {
              syncName: "Pixel 9",
              lastModified,
              windows: [{ tabs: [{ url: "https://a.example/", title: "A" }] }],
            },
          ],
        },
      });
    const reporters = [
      await env.join(syncCode),
      await env.join(syncCode, { detectedDeviceName: "Laptop" }),
      await env.join(syncCode, { browser: "edge" }),
    ];
    for (const key of reporters) await put(key.apiKey, T0);
    const tabs = (await (await env.session(user.id).get("/api/v1/tabs/open")).json()) as {
      synced: { name: string; windows: { tabs: { url: string }[] }[] }[];
    };
    expect(tabs.synced.map((d) => [d.name, d.windows.flatMap((w) => w.tabs.length)])).toEqual([
      ["Pixel 9", [1]],
    ]);
  });

  test("an older synced-tabs snapshot never replaces a newer one", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const put = (lastModified: number, url: string) =>
      env.request("/api/v1/ingest/synced-tabs", {
        method: "PUT",
        headers: { authorization: `Bearer ${key.apiKey}` },
        json: {
          devices: [
            { syncName: "Pixel 9", lastModified, windows: [{ tabs: [{ url, title: "t" }] }] },
          ],
        },
      });
    await put(T0 + 10, "https://new.example/");
    expect(await (await put(T0, "https://old.example/")).json()).toEqual({ updated: 0 });
    const tab = env.db
      .query<{ url: string }, []>(
        "SELECT u.url FROM synced_tabs s JOIN pages p ON p.id = s.page_id JOIN urls u ON u.id = p.url_id",
      )
      .get();
    expect(tab?.url).toBe("https://new.example/");
  });
});

describe("joining with the sync code", () => {
  test("issues a key bound to the installation; wrong and reset codes are rejected", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    expect((await env.join("AAAAA-BBBBB-CCCCC-DDDDD-EEEEE")).status).toBe(401);
    expect((await env.join(syncCode.toLowerCase())).status).toBe(200);
    const s = env.session(user.id);
    expect(
      (await s.send("POST", "/api/v1/sync-code/reset", { signOutEverything: false })).status,
    ).toBe(200);
    expect((await env.join(syncCode)).status).toBe(401);
  });

  test("lists devices for the device choice and attaches a profile to an existing device", async () => {
    const env = setup();
    const { syncCode } = env.user();
    await env.join(syncCode);
    const res = await env.request("/api/v1/ingest/join/devices", {
      method: "POST",
      json: { syncCode },
    });
    const { devices } = (await res.json()) as { devices: { id: number; name: string }[] };
    expect(devices.map((d) => d.name)).toEqual(["Chrome on Windows 11"]);
    await env.join(syncCode, { deviceId: devices[0]?.id, browser: "edge" });
    expect(env.db.query("SELECT count(*) c FROM devices").get()).toEqual({ c: 1 });
    expect(env.db.query("SELECT count(*) c FROM browser_profiles").get()).toEqual({ c: 2 });
  });

  test("joining again revokes the previous key and keeps the profile", async () => {
    const env = setup();
    const { syncCode } = env.user();
    const first = await env.join(syncCode);
    const second = await env.join(syncCode, { installationId: first.installationId });
    expect(second.status).toBe(200);
    const hello = (k: string) =>
      env.request("/api/v1/ingest/hello", { headers: { authorization: `Bearer ${k}` } });
    expect((await hello(first.apiKey)).status).toBe(401);
    expect((await hello(second.apiKey)).status).toBe(200);
    expect(env.db.query("SELECT count(*) c FROM browser_profiles").get()).toEqual({ c: 1 });
  });

  test("an installation can't be taken over by another user", async () => {
    const env = setup();
    const a = await env.join(env.user("alice").syncCode);
    const res = await env.join(env.user("bob").syncCode, { installationId: a.installationId });
    expect(res.status).toBe(409);
  });

  test("join endpoints are rate-limited per IP", async () => {
    const env = setup();
    env.ctx.config.joinRatePerMinute = 3;
    const { createApp } = await import("../src/app.ts");
    const app = createApp(env.ctx, null);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await app.handle(
        new Request("http://localhost/api/v1/ingest/join/devices", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ syncCode: "x" }),
        }),
      );
      statuses.push(res.status);
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });

  test("joining onto an unknown, foreign or placeholder device is 404; bodies are validated", async () => {
    const env = setup();
    const { syncCode } = env.user();
    const first = await env.join(syncCode);
    await env.send(first, [ev.detached("y", T0, "https://p.example/", "synced")]);
    const placeholder = env.db
      .query<{ id: number }, []>("SELECT id FROM devices WHERE kind = 'synced'")
      .get()?.id;
    const bobDevice = await env.join(env.user("bob").syncCode);
    const bobDeviceId = env.db
      .query<{ id: number }, [string]>(
        "SELECT device_id AS id FROM browser_profiles WHERE installation_id = ?",
      )
      .get(bobDevice.installationId)?.id;
    for (const deviceId of [placeholder, bobDeviceId, 999]) {
      const r = await env.join(syncCode, { deviceId });
      expect([r.status, r.code]).toEqual([404, "unknown_device"]);
    }
    const bad = await env.request("/api/v1/ingest/join", {
      method: "POST",
      json: { syncCode, installationId: "short", profile: {} },
    });
    expect(bad.status).toBe(422);
  });
});

describe("ingest endpoints", () => {
  test("hello reports names, server time and limits", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const res = await env.ingest(key.apiKey, "/api/v1/ingest/hello");
    expect(await res.json()).toMatchObject({
      device: { name: "Chrome on Windows 11" },
      profile: { name: "Default" },
      serverTime: env.now(),
      limits: { maxBatchEvents: 500, maxBatchBytes: 1_000_000 },
    });
  });

  test("config has an ETag, answers 304 when unchanged and updates last_seen_at", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    const first = await env.ingest(key.apiKey, "/api/v1/ingest/config");
    const etag = first.headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    const body = (await first.json()) as { rules: { allowedParams: unknown[] } };
    expect(body.rules.allowedParams.length).toBeGreaterThan(0);
    env.setClock(env.now() + 5000);
    const second = await env.ingest(key.apiKey, "/api/v1/ingest/config", {
      headers: { "if-none-match": etag },
    });
    expect(second.status).toBe(304);
    expect(
      env.db.query<{ t: number }, []>("SELECT last_seen_at AS t FROM browser_profiles").get()?.t,
    ).toBe(env.now());
    await env
      .session(user.id)
      .send("POST", "/api/v1/exclusions", { kind: "host", value: "x.example" });
    const third = await env.ingest(key.apiKey, "/api/v1/ingest/config", {
      headers: { "if-none-match": etag },
    });
    expect(third.status).toBe(200);
    expect(third.headers.get("etag")).not.toBe(etag);
  });

  test("batches over 1 MB are 413, over 500 events 422, malformed 422/400", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const big = Array.from({ length: 300 }, (_, i) =>
      ev.visit(`v${i}`, T0, `https://a.com/${"x".repeat(3500)}${i}`),
    );
    const body = JSON.stringify({ installationId: key.installationId, sentAt: T0, events: big });
    const tooLarge = await env.ingest(key.apiKey, "/api/v1/ingest/events", {
      method: "POST",
      // Requests built in-process carry no Content-Length; HTTP clients always send it.
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
      body,
    });
    expect([tooLarge.status, await tooLarge.json()]).toEqual([413, { code: "too_large" }]);
    expect(env.count("visits")).toBe(0);
    const tooMany = await env.ingest(key.apiKey, "/api/v1/ingest/events", {
      method: "POST",
      json: {
        installationId: key.installationId,
        sentAt: T0,
        events: Array.from({ length: 501 }, () => ev.sessionStart("s", T0)),
      },
    });
    expect(tooMany.status).toBe(422);
    const noId = await env.ingest(key.apiKey, "/api/v1/ingest/events", {
      method: "POST",
      json: { sentAt: T0, events: [] },
    });
    expect(noId.status).toBe(422);
    const garbage = await env.ingest(key.apiKey, "/api/v1/ingest/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(garbage.status).toBe(400);
  });

  test("titles, session ends and gaps; duplicates and unknown parents", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const gap = ev.gap(T0 + 10, T0 + 20, "crash");
    const res = await env.send(key, [
      ev.sessionEnd("s1", T0 + 5000),
      ev.sessionStart("s1", T0),
      ev.visit("v1", T0, "https://a.com/"),
      ev.title("v1", T0 + 100, "Renamed"),
      gap,
      ev.visit("v2", T0, "https://a.com/", { sessionId: "nope" }),
      ev.interval(T0 + 10, T0 + 5, "active", "v1"),
      ev.sessionEnd("unknown", T0),
    ]);
    expect(res.results.map((r) => r.code ?? r.status)).toEqual([
      "accepted",
      "accepted",
      "accepted",
      "accepted",
      "accepted",
      "session_unknown",
      "interval_negative",
      "session_unknown",
    ]);
    const again = await env.send(key, [ev.sessionEnd("s1", T0 + 6000), gap]);
    expect(again.results.map((r) => r.status)).toEqual(["duplicate", "duplicate"]);
    expect(env.db.query("SELECT ended_at, end_reason FROM browser_sessions").get()).toEqual({
      ended_at: T0 + 5000,
      end_reason: "shutdown",
    });
    expect(env.db.query("SELECT cause FROM gaps").all()).toEqual([{ cause: "crash" }]);
    expect(env.db.query("SELECT count(*) AS c FROM title_snapshots").get()).toEqual({ c: 2 });
  });

  test("an imported visit within ±2 s of a live visit of the same URL is a duplicate", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    await env.send(key, [ev.sessionStart("s1", T0), ev.visit("live", T0, "https://a.com/")]);
    const res = await env.send(key, [
      ev.detached("import:1", T0 + 2000, "https://a.com/", "import"),
      ev.detached("import:2", T0 + 2001, "https://a.com/", "import"),
    ]);
    expect(res.results.map((r) => r.status)).toEqual(["duplicate", "accepted"]);
  });

  test("every batch is recorded for diagnostics with its clock offset", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    await env.send(
      key,
      [ev.sessionStart("s1", T0), ev.visit("x", T0, "ftp://x/")],
      env.now() - 1000,
    );
    expect(
      env.db
        .query("SELECT clock_offset_ms, accepted, rejected, first_error FROM ingest_batches")
        .get(),
    ).toEqual({ clock_offset_ms: 1000, accepted: 1, rejected: 1, first_error: "invalid_url" });
  });
});
