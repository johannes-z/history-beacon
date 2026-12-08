// Benchmarks every route that queries SQLite against a seeded multi-year history.
// Usage: bun bench/queries.ts [--db <seed file>] [--days 730] [--per-day 400] [--runs 7] [--only <substring>] [--json <out>]
import { copyFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { encodeCursor } from "@hb/shared/visits";
import type { TelemetryEvent } from "@hb/shared/telemetry";
import { issueKey } from "../src/auth/apiKeys.ts";
import { isMigrated, MIGRATIONS, openDatabase } from "../src/db/db.ts";
import { syncedProfile } from "../src/devices/repo.ts";
import { pruneOrphans } from "../src/ingest/pages.ts";
import { DAY, setup } from "../test/helpers.ts";

const { values: args } = parseArgs({
  options: {
    db: { type: "string" },
    days: { type: "string", default: "730" },
    "per-day": { type: "string", default: "400" },
    runs: { type: "string", default: "7" },
    only: { type: "string" },
    json: { type: "string" },
  },
});
const DAYS = Number(args.days);
const PER_DAY = Number(args["per-day"]);
const RUNS = Number(args.runs);
const HOUR = 3_600_000;
// A Monday evening: "now" for every request.
const END = Date.UTC(2026, 5, 1, 18, 0);
const START = END - DAYS * DAY;
// The bench sends far more batches than one browser may.
const BENCH_ENV = { INGEST_RATE_PER_MINUTE: "1000000" };
const print = (line: string) => process.stdout.write(`${line}\n`);

let state = 42;
function random() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
/** Zipf-like index in [0, n): a few items are picked most of the time, like real browsing. */
const zipf = (n: number) => Math.min(n - 1, Math.floor(n ** random()) - 1);
const pick = <T>(items: readonly T[]): T => {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("pick from empty list");
  return item;
};

const WORDS = Array.from({ length: 3000 }, (_, i) => {
  const syllables = ["ka", "lo", "mi", "ne", "ru", "sa", "to", "vi", "ze", "qu", "bri", "dor"];
  let w = "";
  for (let n = i + 7; n > 0; n = Math.floor(n / 12)) w += syllables[n % 12];
  return w;
});

type Env = ReturnType<typeof setup>;

/** Inserts the dataset with plain SQL: the ingest API would take hours for this volume. */
function seed(env: Env) {
  const { db } = env;
  env.setClock(START);
  const main = env.user("main", true).user;
  const others = [env.user("other1").user, env.user("other2").user];
  const profileOf = (userId: number, device: string, installation: string) => {
    const d = db
      .query<{ id: number }, [number, string, number]>(
        "INSERT INTO devices (user_id, kind, name, name_source, detected_name, platform, created_at) VALUES (?, 'tracked', ?, 'auto', ?2, 'win', ?3) RETURNING id",
      )
      .get(userId, device, START);
    return (
      db
        .query<{ id: number }, [number, number, string, number]>(
          `INSERT INTO browser_profiles (device_id, user_id, name, name_source, detected_name, browser, browser_version, installation_id, sync_interval_ms, last_seen_at, created_at)
         VALUES (?, ?, 'Default', 'auto', 'Default', 'chrome', '131', ?, 60000, ?4, ?4) RETURNING id`,
        )
        .get(d?.id ?? 0, userId, installation, END)?.id ?? 0
    );
  };

  const domains: { id: number; name: string }[] = [];
  const hosts: { id: number; name: string; domainId: number; urls: number[] }[] = [];
  const insDomain = db.query<{ id: number }, [string]>(
    "INSERT INTO domains (name) VALUES (?) RETURNING id",
  );
  const insHost = db.query<{ id: number }, [string, number]>(
    "INSERT INTO hosts (hostname, domain_id) VALUES (?, ?) RETURNING id",
  );
  const insUrl = db.query<{ id: number }, [string, number]>(
    "INSERT INTO urls (url, host_id) VALUES (?, ?) RETURNING id",
  );
  const insTitle = db.query<{ id: number }, [string]>(
    "INSERT INTO titles (text) VALUES (?) ON CONFLICT (text) DO UPDATE SET text = excluded.text RETURNING id",
  );
  const insPage = db.query<{ id: number }, [number, number]>(
    "INSERT INTO pages (url_id, title_id) VALUES (?, ?) ON CONFLICT DO UPDATE SET url_id = excluded.url_id RETURNING id",
  );
  const insSession = db.query<{ id: number }, [number, string, number, number | null]>(
    "INSERT INTO browser_sessions (profile_id, client_id, started_at, ended_at, end_reason) VALUES (?, ?, ?, ?4, CASE WHEN ?4 IS NULL THEN NULL ELSE 'shutdown' END) RETURNING id",
  );
  const insVisit = db.query<
    { id: number },
    [
      number,
      number,
      string,
      number,
      number,
      number,
      number | null,
      number | null,
      number,
      number | null,
      string,
      string,
      number | null,
      number | null,
      number,
    ]
  >(
    `INSERT INTO visits (profile_id, user_id, client_id, page_id, url_id, host_id, session_id, tab_id, window_id, started_at, ended_at, end_reason, transition, qualifiers, source, foreground_ms, active_ms, received_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, ?10, CASE WHEN ?10 IS NULL THEN NULL ELSE 'navigated' END, ?11, '', ?12, ?13, ?14, ?15) RETURNING id`,
  );
  const insSnapshot = db.query(
    "INSERT INTO title_snapshots (visit_id, title_id, observed_at, client_id) VALUES (?, ?, ?, ?)",
  );
  const insInterval = db.query(
    "INSERT INTO activity_intervals (profile_id, user_id, client_id, visit_id, started_at, ended_at, state) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const insGap = db.query(
    "INSERT INTO gaps (profile_id, user_id, client_id, started_at, ended_at, cause) VALUES (?, ?, ?, ?, ?, 'sleep')",
  );

  const titleCache = new Map<string, number>();
  const titleId = (text: string) => {
    let id = titleCache.get(text);
    if (id === undefined) {
      id = insTitle.get(text)?.id ?? 0;
      titleCache.set(text, id);
    }
    return id;
  };
  const urlTitle = new Map<number, string>();
  const pageCache = new Map<string, number>();
  const pageId = (urlId: number, title: string) => {
    const key = `${urlId}:${title}`;
    let id = pageCache.get(key);
    if (id === undefined) {
      id = insPage.get(urlId, titleId(title))?.id ?? 0;
      pageCache.set(key, id);
    }
    return id;
  };
  const sentence = (n: number) =>
    Array.from({ length: n }, () => WORDS[zipf(WORDS.length)]).join(" ");

  db.transaction(() => {
    for (let i = 0; i < 2500; i++) {
      const name =
        i < 5
          ? (["github.com", "google.com", "youtube.com", "wikipedia.org", "stackoverflow.com"][i] ??
            "")
          : `${WORDS[i]}${i}.com`;
      domains.push({ id: insDomain.get(name)?.id ?? 0, name });
    }
    for (let i = 0; i < 4000; i++) {
      const domain = domains[i < 2500 ? i : zipf(200)];
      if (!domain) throw new Error("no domain");
      const name =
        i < 2500
          ? i % 3 === 0
            ? `www.${domain.name}`
            : domain.name
          : `${WORDS[i % WORDS.length]}.${domain.name}`;
      hosts.push({
        id: insHost.get(name, domain.id)?.id ?? 0,
        name,
        domainId: domain.id,
        urls: [],
      });
    }

    let visits = 0;
    let intervals = 0;
    const visitDay = (
      userId: number,
      profileId: number,
      syncedProfileId: number,
      day: number,
      count: number,
      last: boolean,
    ) => {
      const dayStart = START + day * DAY;
      const sessionId =
        insSession.get(
          profileId,
          crypto.randomUUID(),
          dayStart + 7 * HOUR,
          last ? null : dayStart + 23 * HOUR,
        )?.id ?? 0;
      let at = dayStart + 7 * HOUR + between(0, HOUR);
      for (let n = 0; n < count; n++) {
        const host = hosts[zipf(hosts.length)];
        if (!host) throw new Error("no host");
        let urlId: number;
        if (host.urls.length === 0 || random() < 0.3) {
          urlId =
            insUrl.get(
              `https://${host.name}/${sentence(between(1, 3)).replaceAll(" ", "/")}?id=${host.urls.length}`,
              host.id,
            )?.id ?? 0;
          host.urls.push(urlId);
          urlTitle.set(urlId, `${sentence(between(2, 8))} - ${host.name}`);
        } else urlId = host.urls[host.urls.length - 1 - zipf(host.urls.length)] ?? 0;
        if (random() < 0.05) urlTitle.set(urlId, `${sentence(between(2, 8))} - ${host.name}`);
        const title = urlTitle.get(urlId) ?? "";
        const r = random();
        const source =
          r < 0.88 ? "navigation" : r < 0.9 ? "observed" : r < 0.96 ? "import" : "synced";
        const live = source === "navigation" || source === "observed";
        const gap = between(5_000, Math.floor((14 * HOUR) / count) * 2);
        const duration = Math.min(gap, between(2_000, 20 * 60_000));
        // Visits still open: those of the last session, and the odd one whose end never arrived.
        const open = !live || (last && count - n <= 30) || random() < 0.005;
        const pid = source === "synced" ? syncedProfileId : profileId;
        const active = live ? Math.floor(duration * 0.7) : null;
        const v =
          insVisit.get(
            pid,
            userId,
            crypto.randomUUID(),
            pageId(urlId, title),
            urlId,
            host.id,
            live ? sessionId : null,
            live ? between(1, 40) : null,
            at,
            open ? null : at + duration,
            pick(["link", "link", "link", "typed", "auto_bookmark", "reload", "generated"]),
            source,
            live ? duration : null,
            active,
            at,
          )?.id ?? 0;
        insSnapshot.run(v, titleId(title), at, crypto.randomUUID());
        if (live && active !== null) {
          insInterval.run(profileId, userId, crypto.randomUUID(), v, at, at + active, "active");
          insInterval.run(
            profileId,
            userId,
            crypto.randomUUID(),
            v,
            at + active,
            at + duration,
            "idle",
          );
          intervals += 2;
          if (random() < 0.1) {
            insInterval.run(
              profileId,
              userId,
              crypto.randomUUID(),
              null,
              at + duration,
              at + gap,
              random() < 0.5 ? "unfocused" : "locked",
            );
            intervals++;
          }
        }
        at += gap;
        visits++;
      }
      if (random() < 0.3)
        insGap.run(
          profileId,
          userId,
          crypto.randomUUID(),
          dayStart + 2 * HOUR,
          dayStart + 6 * HOUR,
        );
    };

    const work = profileOf(main.id, "Work PC", crypto.randomUUID());
    const laptop = profileOf(main.id, "Laptop", crypto.randomUUID());
    const home = profileOf(main.id, "Home PC", crypto.randomUUID());
    const mainSynced = syncedProfile(db, main.id, "chrome", START);
    for (let day = 0; day < DAYS; day++) {
      const weekday = new Date(START + day * DAY).getUTCDay();
      const weekend = weekday === 0 || weekday === 6;
      const count = Math.max(
        10,
        Math.round(PER_DAY * (weekend ? 0.5 : 1) * (0.6 + random() * 0.8)),
      );
      const last = day === DAYS - 1;
      if (weekend) visitDay(main.id, home, mainSynced, day, count, last);
      else {
        visitDay(main.id, work, mainSynced, day, Math.round(count * 0.7), last);
        visitDay(main.id, laptop, mainSynced, day, Math.round(count * 0.3), last);
      }
    }
    for (const o of others) {
      const p = profileOf(o.id, "Other PC", crypto.randomUUID());
      const s = syncedProfile(db, o.id, "edge", START);
      for (let day = DAYS - 60; day < DAYS; day++) visitDay(o.id, p, s, day, 50, day === DAYS - 1);
    }

    const iconHosts = hosts.filter(() => random() < 0.7);
    const insIcon = db.query(
      "INSERT INTO host_icons (user_id, host_id, url, updated_at) VALUES (?, ?, ?, ?)",
    );
    for (const h of iconHosts)
      insIcon.run(main.id, h.id, `https://${h.name}/favicon.ico`, END - DAY);
    const colors = [
      "#e11d48",
      "#2563eb",
      "#16a34a",
      "#ca8a04",
      "#9333ea",
      "#0891b2",
      "#ea580c",
      "#4b5563",
    ];
    const categories = colors.map(
      (color, i) =>
        db
          .query<{ id: number }, [number, string, string]>(
            "INSERT INTO categories (user_id, name, color) VALUES (?, ?, ?) RETURNING id",
          )
          .get(main.id, `Category ${i}`, color)?.id ?? 0,
    );
    const insDomainCategory = db.query(
      "INSERT INTO domain_categories (user_id, domain_id, category_id, source) VALUES (?, ?, ?, ?)",
    );
    for (const d of domains)
      if (random() < 0.3)
        insDomainCategory.run(main.id, d.id, pick(categories), random() < 0.2 ? "manual" : "rule");
    const insRule = db.query(
      "INSERT INTO category_rules (user_id, category_id, kind, value, priority) VALUES (?, ?, ?, ?, 0)",
    );
    for (let i = 0; i < 20; i++)
      insRule.run(
        main.id,
        pick(categories),
        i % 2 ? "suffix" : "domain",
        domains[i * 7]?.name ?? "x.com",
      );
    const insExclusion = db.query(
      "INSERT INTO exclusion_rules (user_id, profile_id, kind, value, created_at) VALUES (?, NULL, ?, ?, ?)",
    );
    for (const [kind, value] of [
      ["host", "bank.example"],
      ["suffix", "internal.corp"],
      ["pattern", "*://*/private/*"],
    ] as const)
      insExclusion.run(main.id, kind, value, START);

    const insSynced = db.query<{ id: number }, [number, string, number]>(
      "INSERT INTO synced_devices (user_id, sync_name, browser, last_modified, reported_at) VALUES (?, ?, 'chrome', ?3, ?3) RETURNING id",
    );
    const insTab = db.query(
      "INSERT INTO synced_tabs (synced_device_id, window_index, position, page_id) VALUES (?, ?, ?, ?)",
    );
    const pages = [...pageCache.values()];
    for (const name of ["Phone", "Tablet", "Old laptop", "Work PC"]) {
      const sd = insSynced.get(main.id, name, END - HOUR)?.id ?? 0;
      for (let t = 0; t < 25; t++) insTab.run(sd, t % 2, t, pick(pages));
    }
    const insTomb = db.query(
      "INSERT OR IGNORE INTO tombstones (profile_id, client_id, deleted_at) VALUES (?, ?, ?)",
    );
    for (let i = 0; i < 5000; i++)
      insTomb.run(
        pick([work, laptop, home, mainSynced]),
        crypto.randomUUID(),
        END - between(0, 100) * DAY,
      );
    const insPurge = db.query(
      "INSERT INTO purges (user_id, from_at, to_at, domain_id, deleted_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (let i = 0; i < 10; i++) {
      const from = START + between(0, DAYS - 2) * DAY;
      insPurge.run(
        main.id,
        from,
        from + HOUR,
        i % 2 ? pick(domains).id : null,
        END - between(0, 100) * DAY,
      );
    }
    const insBatch = db.query(
      "INSERT INTO ingest_batches (profile_id, received_at, sent_at, clock_offset_ms, accepted, duplicate, rejected, deferred, first_error) VALUES (?, ?2, ?2, 0, 20, 0, 0, 0, NULL)",
    );
    for (let i = 0; i < 40_000; i++)
      insBatch.run(pick([work, laptop, home]), END - between(0, 30 * 24 * 60) * 60_000);
    print(
      `seeded ${visits} visits, ${intervals} intervals, ${pageCache.size} pages, ${hosts.length} hosts`,
    );
  })();
}

type Case = {
  name: string;
  run: () => Promise<Response> | Response;
  /** Mutating cases change the data: they run once unless they are idempotent enough to repeat. */
  runs?: number;
};

async function main() {
  const seedPath = args.db;
  let workPath = ":memory:";
  if (seedPath) {
    workPath = `${seedPath}.work`;
    if (!existsSync(seedPath)) {
      const db = openDatabase(seedPath);
      seed(setup({ db, env: BENCH_ENV }));
      db.run("PRAGMA wal_checkpoint(TRUNCATE)");
      db.close();
    }
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${workPath}${suffix}`, { force: true });
    copyFileSync(seedPath, workPath);
  }
  const db = openDatabase(workPath);
  const pending = !isMigrated(db) && seedPath;
  const migrateStart = performance.now();
  const env = setup({ db, env: BENCH_ENV });
  if (pending)
    print(
      `migrations to v${Math.max(...MIGRATIONS.map((m) => m.version))}: ${(performance.now() - migrateStart).toFixed(0)} ms`,
    );
  if (!seedPath) seed(env);
  env.setClock(END);

  const userId =
    db.query<{ id: number }, []>("SELECT id FROM users WHERE subject = 'main'").get()?.id ?? 0;
  const profile = db
    .query<{ id: number; installation_id: string }, [number]>(
      "SELECT id, installation_id FROM browser_profiles WHERE user_id = ? AND installation_id IS NOT NULL ORDER BY id LIMIT 1",
    )
    .get(userId);
  if (!profile) throw new Error("no profile seeded");
  const apiKey = issueKey(
    db,
    { userId, profileId: profile.id, installationId: profile.installation_id, expiresAt: null },
    END,
  );
  const key = { apiKey, installationId: profile.installation_id };
  const s = env.session(userId, "oidc", END);
  const counts = db
    .query<{ v: number; ai: number }, []>(
      "SELECT (SELECT count(*) FROM visits) AS v, (SELECT count(*) FROM activity_intervals) AS ai",
    )
    .get();
  print(`dataset: ${counts?.v} visits, ${counts?.ai} intervals; runs per case: ${RUNS}`);

  const old = db
    .query<{ id: number; started_at: number }, [number, number]>(
      "SELECT id, started_at FROM visits WHERE user_id = ? AND started_at < ? AND source != 'observed' ORDER BY started_at DESC LIMIT 1",
    )
    .get(userId, END - 200 * DAY);
  const someVisit = old?.id ?? 1;
  const laptop = db
    .query<{ id: number }, [number]>("SELECT id FROM devices WHERE user_id = ? AND name = 'Laptop'")
    .get(userId)?.id;
  const deepCursor = encodeCursor([old?.started_at ?? 0, someVisit]);
  const topDomain = "github.com";
  const d30 = `from=${END - 30 * DAY}&to=${END}`;
  const d7 = `from=${END - 7 * DAY}&to=${END}`;
  const d1 = `from=${END - DAY}&to=${END}`;
  const rare = WORDS[2500];
  const common = WORDS[3];
  const q = (v: string) => encodeURIComponent(v);
  let seq = 0;
  let k = 0;
  const id = () => `bench-${++seq}-${crypto.randomUUID()}`;

  const liveBatch = (): TelemetryEvent[] => {
    const at = env.now() - 60_000;
    const sessionId = id();
    const events: TelemetryEvent[] = [
      { type: "session_start", eventId: id(), sessionId, at: at - 1000 },
    ];
    for (let i = 0; i < 40; i++) {
      const visitId = id();
      const t = at + i * 100;
      events.push(
        {
          type: "visit_start",
          eventId: id(),
          visitId,
          sessionId,
          tabId: 1,
          windowId: 1,
          url: `https://${pick(["github.com", "www.google.com", `${WORDS[9]}9.com`])}/bench/${seq}`,
          title: `Bench ${seq}`,
          at: t,
          transition: "link",
          qualifiers: [],
          source: "navigation",
        },
        { type: "interval", eventId: id(), start: t, end: t + 50, state: "active", visitId },
        { type: "visit_end", eventId: id(), visitId, at: t + 99, reason: "navigated" },
      );
    }
    return events;
  };
  const syncedBatch = (): TelemetryEvent[] =>
    Array.from({ length: 200 }, (_, i) => ({
      type: "visit_start" as const,
      eventId: id(),
      visitId: id(),
      url: `https://${hosts(i)}/synced/${seq}`,
      title: `Synced ${seq}`,
      at: END - 10 * DAY + seq * 1000 + i * 61_000,
      transition: "link" as const,
      qualifiers: [],
      source: "synced" as const,
    }));
  const hostNames = db
    .query<{ hostname: string }, []>("SELECT hostname FROM hosts ORDER BY id LIMIT 200")
    .all()
    .map((h) => h.hostname);
  const hosts = (i: number) => hostNames[i % hostNames.length] ?? "github.com";

  const ingest = (path: string, init: RequestInit & { json?: unknown } = {}) =>
    env.ingest(apiKey, path, init);
  const get = (path: string) => () => s.get(`/api/v1${path}`);
  const cases: Case[] = [
    { name: "visits: default", run: get("/visits") },
    { name: "visits: deep cursor", run: get(`/visits?cursor=${q(deepCursor)}`) },
    { name: "visits: last 7 days", run: get(`/visits?${d7}`) },
    { name: "visits: q common word", run: get(`/visits?q=${common}`) },
    { name: "visits: q rare word", run: get(`/visits?q=${rare}`) },
    { name: "visits: q 2 chars", run: get("/visits?q=ka") },
    { name: "visits: q title:", run: get(`/visits?q=${q(`title:${common}`)}`) },
    { name: "visits: q domain:", run: get(`/visits?q=${q(`domain:${topDomain}`)}`) },
    { name: "visits: q -domain:", run: get(`/visits?q=${q(`-domain:${topDomain}`)}`) },
    { name: "visits: q host:", run: get(`/visits?q=${q(`host:${hosts(150)}`)}`) },
    { name: "visits: q device:", run: get(`/visits?q=${q("device:Laptop")}`) },
    { name: "visits: q category:", run: get(`/visits?q=${q('category:"Category 1"')}`) },
    { name: "visits: q weekday:", run: get(`/visits?q=${q("weekday:sat")}`) },
    { name: "visits: q hour:", run: get(`/visits?q=${q("hour:3")}`) },
    { name: "visits: q source:import", run: get(`/visits?q=${q("source:import")}`) },
    { name: "visits: q duration>", run: get(`/visits?q=${q("duration:>10m")}`) },
    { name: "visits: sort title", run: get("/visits?sort=title") },
    { name: "visits: sort domain", run: get("/visits?sort=domain") },
    { name: "visits: sort active", run: get("/visits?sort=active") },
    { name: "visits: sort time asc", run: get("/visits?dir=asc") },
    { name: "visits: group domain", run: get("/visits?group=domain") },
    { name: "visits: group device", run: get("/visits?group=device") },
    { name: "visits: group session", run: get("/visits?group=session") },
    { name: "visits: detail", run: get(`/visits/${someVisit}`) },
    { name: "visits: export 30d json", run: get(`/visits/export?${d30}`) },
    {
      name: "visits: export domain csv",
      run: get(`/visits/export?format=csv&q=${q(`host:${hosts(150)}`)}`),
    },
    { name: "tabs: open", run: get("/tabs/open") },
    { name: "devices", run: get("/devices") },
    { name: "stats: summary 30d", run: get(`/stats/summary?${d30}`) },
    { name: "stats: summary all", run: get("/stats/summary") },
    { name: "stats: summary 30d q", run: get(`/stats/summary?${d30}&q=${common}`) },
    { name: "stats: compare 30d", run: get(`/stats/compare?${d30}`) },
    { name: "stats: series day 30d", run: get(`/stats/series?${d30}`) },
    { name: "stats: series hour 1d", run: get(`/stats/series?${d1}&unit=hour`) },
    { name: "stats: series day all", run: get("/stats/series") },
    { name: "stats: series month all", run: get("/stats/series?unit=month") },
    { name: "stats: series day 30d q", run: get(`/stats/series?${d30}&q=${common}`) },
    { name: "stats: top-domains 30d", run: get(`/stats/top-domains?${d30}`) },
    { name: "stats: top-domains all active", run: get("/stats/top-domains?by=active") },
    { name: "stats: top-hosts 30d", run: get(`/stats/top-hosts?${d30}`) },
    { name: "stats: top-hosts all", run: get("/stats/top-hosts") },
    { name: "stats: heatmap 30d", run: get(`/stats/heatmap?${d30}`) },
    { name: "stats: heatmap all", run: get("/stats/heatmap") },
    { name: "stats: devices 30d", run: get(`/stats/devices?${d30}`) },
    { name: "stats: devices all profile", run: get("/stats/devices?by=profile") },
    { name: "stats: categories 30d", run: get(`/stats/categories?${d30}`) },
    { name: "stats: categories all", run: get("/stats/categories") },
    { name: "stats: new-vs-returning 30d", run: get(`/stats/new-vs-returning?${d30}`) },
    { name: "stats: new-vs-returning all", run: get("/stats/new-vs-returning") },
    { name: "stats: revisits 30d", run: get(`/stats/revisits?${d30}`) },
    { name: "stats: revisits all", run: get("/stats/revisits") },
    { name: "stats: sessions 30d", run: get(`/stats/sessions?${d30}`) },
    { name: "stats: sessions all", run: get("/stats/sessions") },
    { name: "stats: timeline 1d", run: get(`/stats/timeline?${d1}`) },
    {
      name: "stats: timeline 31d grouped",
      run: get(`/stats/timeline?from=${END - 31 * DAY}&to=${END}&resolution=${HOUR}`),
    },
    { name: "stats: domain all", run: get(`/stats/domain/${topDomain}`) },
    { name: "stats: domain 30d", run: get(`/stats/domain/${topDomain}?${d30}`) },
    { name: "diagnostics: ingest", run: get("/diagnostics/ingest") },
    { name: "settings: categories", run: get("/categories") },
    { name: "admin: users", run: get("/admin/users") },
    { name: "admin: metrics", run: get("/admin/metrics") },
    {
      name: "admin: retention preview",
      run: () => s.send("POST", "/api/v1/admin/retention/preview", { days: 365 }),
    },
    { name: "ingest: config", run: () => ingest("/api/v1/ingest/config") },
    { name: "ingest: icons missing", run: () => ingest("/api/v1/ingest/icons/missing") },
    {
      name: "ingest: icons missing deep",
      run: () => ingest(`/api/v1/ingest/icons/missing?after=${hosts(100)}`),
    },
    {
      name: "ingest: icons put",
      run: () =>
        ingest("/api/v1/ingest/icons", {
          method: "PUT",
          json: {
            icons: hostNames
              .slice(0, 100)
              .map((host) => ({ host, favIconUrl: `https://${host}/i.png` })),
          },
        }),
    },
    {
      name: "ingest: 40 live visits",
      run: () => env.send(key, liveBatch()).then((r) => new Response(null, { status: r.status })),
    },
    {
      name: "ingest: 200 synced visits",
      run: () => env.send(key, syncedBatch()).then((r) => new Response(null, { status: r.status })),
    },
    {
      name: "ingest: synced tabs",
      run: () =>
        ingest("/api/v1/ingest/synced-tabs", {
          method: "PUT",
          json: {
            devices: [
              {
                syncName: "Phone",
                lastModified: env.now() + ++seq,
                windows: [
                  { tabs: hostNames.slice(0, 25).map((h) => ({ url: `https://${h}/`, title: h })) },
                ],
              },
            ],
          },
        }),
    },
    { name: "data: export", run: get("/data/export"), runs: 1 },
    {
      name: "settings: add category rule",
      run: () =>
        s.send("POST", "/api/v1/category-rules", {
          categoryId: 1,
          kind: "suffix",
          value: `${WORDS[++k]}.com`,
        }),
      runs: 3,
    },
    { name: "prune orphans (no-op)", run: () => (pruneOrphans(db), new Response()), runs: 3 },
    {
      name: "visits: delete by host",
      run: () => s.send("DELETE", "/api/v1/visits", { q: `host:${hosts(40 + ++k)}` }),
      runs: 3,
    },
    {
      name: "settings: exclusion delete existing",
      run: () =>
        s.send("POST", "/api/v1/exclusions", {
          kind: "host",
          value: hosts(60 + ++k),
          deleteExisting: true,
        }),
      runs: 3,
    },
    {
      name: "data: purge domain",
      run: () =>
        s.send("POST", "/api/v1/data/purge", {
          scope: "domain",
          domain: `${WORDS[80 + ++k]}${80 + k}.com`,
        }),
      runs: 3,
    },
    {
      name: "data: purge 1 day",
      run: () =>
        s.send("POST", "/api/v1/data/purge", {
          scope: "range",
          from: END - (300 + ++k) * DAY,
          to: END - (299 + k) * DAY,
        }),
      runs: 3,
    },
    { name: "devices: delete", run: () => s.send("DELETE", `/api/v1/devices/${laptop}`), runs: 1 },
    {
      name: "admin: retention 365d",
      run: () => s.send("PUT", "/api/v1/admin/retention", { days: 365 }),
      runs: 1,
    },
  ];

  const results: { name: string; median: number; min: number; max: number; runs: number }[] = [];
  for (const c of cases) {
    if (args.only && !c.name.includes(args.only)) continue;
    const runs = c.runs ?? RUNS;
    const warm = c.runs === undefined;
    if (warm) await (await c.run()).arrayBuffer();
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      const t = performance.now();
      const res = await c.run();
      await res.arrayBuffer();
      times.push(performance.now() - t);
      if (res.status >= 400) throw new Error(`${c.name}: HTTP ${res.status}`);
    }
    times.sort((a, b) => a - b);
    const r = {
      name: c.name,
      median: times[Math.floor(times.length / 2)] ?? 0,
      min: times[0] ?? 0,
      max: times.at(-1) ?? 0,
      runs,
    };
    results.push(r);
    print(
      `${r.name.padEnd(40)} ${r.median.toFixed(2).padStart(10)} ms  (min ${r.min.toFixed(2)}, max ${r.max.toFixed(2)}, n=${runs})`,
    );
  }
  if (args.json) writeFileSync(args.json, JSON.stringify(results, null, 2));
  db.close();
}

await main();
