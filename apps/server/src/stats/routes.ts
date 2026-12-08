import type { Database } from "bun:sqlite";
import { Elysia, t } from "elysia";
import type { AppContext } from "../context.ts";
import { visitWhere, type SqlParam, type VisitFilter, type Where } from "../history/filters.ts";
import { filterOf } from "../history/filters.ts";
import { FilterQuery } from "../history/routes.ts";
import { sessionGuard } from "../http.ts";
import { getPreferences } from "../users.ts";
import { buckets, hourSql, offsetSegments, weekdaySql, type BucketUnit } from "./buckets.ts";
import { activitySegments, groupVisits } from "./timeline.ts";

const DAY = 86_400_000;
// A 31-day month plus the hour a DST change can add to it.
const MAX_TIMELINE_SPAN = 31 * DAY + 3_600_000;

type Range = { from: number; to: number };

/** Without `from` the range is all time: it starts at the user's first visit. */
function range(db: Database, f: VisitFilter, now: number): Range {
  const to = f.to ?? now;
  if (f.from !== null) return { from: f.from, to };
  const first = db
    .query<{ first: number | null }, [number]>(
      "SELECT min(started_at) AS first FROM visits WHERE user_id = ?",
    )
    .get(f.userId);
  return { from: Math.min(first?.first ?? to, to), to };
}

/** Visits counted as history entries (observed tabs excluded). */
function countWhere(f: VisitFilter, r: Range): Where {
  return visitWhere({ ...f, from: r.from, to: r.to });
}

/** The user's intervals within `bounds`; with a search query only those of matching visits (incl. observed). */
function intervalsMatching(f: VisitFilter, bounds: Where): Where {
  const base = `ai.user_id = ? AND ${bounds.sql}`;
  const params = [f.userId, ...bounds.params];
  if (!f.q) return { sql: base, params };
  const v = visitWhere({ ...f, from: null, to: null }, { includeObserved: true });
  // Checked per interval in range: listing the matching visits first would read all of them, whatever the range.
  return {
    sql: `${base} AND EXISTS (SELECT 1 FROM visits v WHERE v.id = ai.visit_id AND ${v.sql})`,
    params: [...params, ...v.params],
  };
}

/** Intervals overlapping the range; ingest rejects longer ones than `maxIntervalMs`, which bounds the index range from below. */
function intervalWhere(f: VisitFilter, r: Range, maxIntervalMs: number): Where {
  return intervalsMatching(f, {
    sql: "ai.started_at < ? AND ai.started_at > ? AND ai.ended_at > ?",
    params: [r.to, r.from - maxIntervalMs, r.from],
  });
}

// Materialized: read through json_each, the JSON would be parsed again for every row joined to it.
const BUCKETS =
  "b AS MATERIALIZED (SELECT value ->> 0 AS key, value ->> 1 AS start, value ->> 2 AS end FROM json_each(?))";
const SEGMENTS =
  "s AS MATERIALIZED (SELECT value ->> 0 AS start, value ->> 1 AS end, value ->> 2 AS offset FROM json_each(?))";

/** Clips intervals to the range so a long interval crossing the edge is counted only inside it. */
const clipped = (from: number, to: number) =>
  `max(0, min(ai.ended_at, ${Math.floor(to)}) - max(ai.started_at, ${Math.floor(from)}))`;

function one<T>(db: Database, sql: string, params: SqlParam[]): T {
  const row = db.query<T, SqlParam[]>(sql).get(...params);
  if (!row) throw new Error("aggregate returned no row");
  return row;
}

type ActivitySession = {
  start: number;
  end: number;
  foregroundMs: number;
  activeMs: number;
  profileIds: number[];
};

/** Activity sessions, newest first: active/idle intervals clustered by a gap threshold, in JS since window functions are several times slower. */
function activitySessions(
  db: Database,
  f: VisitFilter,
  r: Range,
  maxIntervalMs: number,
  gapMs: number,
): ActivitySession[] {
  const iw = intervalWhere(f, r, maxIntervalMs);
  const rows = db
    .query<{ start: number; end: number; active: number; profileId: number }, SqlParam[]>(
      `SELECT ai.started_at AS start, ai.ended_at AS end, ai.state = 'active' AS active, ai.profile_id AS profileId
       FROM activity_intervals ai WHERE ${iw.sql} AND ai.state IN ('active', 'idle') ORDER BY ai.started_at`,
    )
    .all(...iw.params);
  const sessions: (Omit<ActivitySession, "profileIds"> & { profiles: Set<number> })[] = [];
  let current: (typeof sessions)[number] | undefined;
  for (const { start, end, active, profileId } of rows) {
    if (!current || start - current.end > gapMs) {
      current = { start, end, foregroundMs: 0, activeMs: 0, profiles: new Set() };
      sessions.push(current);
    }
    current.end = Math.max(current.end, end);
    current.foregroundMs += end - start;
    if (active) current.activeMs += end - start;
    current.profiles.add(profileId);
  }
  return sessions.reverse().map(({ profiles, ...s }) => ({ ...s, profileIds: [...profiles] }));
}

function summary(db: Database, f: VisitFilter, r: Range, maxIntervalMs: number, gapMs: number) {
  const w = countWhere(f, r);
  const counts = one<{
    visits: number;
    urls: number;
    domains: number;
    measured: number;
    avgActive: number | null;
    medianActive: number | null;
    openTabMs: number | null;
  }>(
    db,
    `SELECT count(*) AS visits, count(DISTINCT v.url_id) AS urls,
       count(DISTINCT (SELECT domain_id FROM hosts WHERE id = v.host_id)) AS domains,
       count(v.active_ms) AS measured, avg(v.active_ms) AS avgActive, median(v.active_ms) AS medianActive,
       sum(v.ended_at - v.started_at) AS openTabMs
     FROM visits v WHERE ${w.sql}`,
    w.params,
  );
  const iw = intervalWhere(f, r, maxIntervalMs);
  const time = one<{ activeMs: number | null; foregroundMs: number | null; days: number }>(
    db,
    `SELECT sum(CASE WHEN ai.state = 'active' THEN ${clipped(r.from, r.to)} END) AS activeMs,
       sum(CASE WHEN ai.state IN ('active', 'idle') THEN ${clipped(r.from, r.to)} END) AS foregroundMs,
       count(DISTINCT ai.started_at / ${DAY}) AS days
     FROM activity_intervals ai WHERE ${iw.sql}`,
    iw.params,
  );
  const sessions = activitySessions(db, f, r, maxIntervalMs, gapMs).length;
  return {
    visits: counts.visits,
    uniqueUrls: counts.urls,
    uniqueDomains: counts.domains,
    measuredVisits: counts.measured,
    unmeasuredVisits: counts.visits - counts.measured,
    activeMs: time.activeMs ?? 0,
    foregroundMs: time.foregroundMs ?? 0,
    openTabMs: counts.openTabMs,
    avgVisitActiveMs: counts.avgActive === null ? null : Math.round(counts.avgActive),
    medianVisitActiveMs: counts.medianActive === null ? null : Math.round(counts.medianActive),
    avgDailyActiveMs:
      time.activeMs === null
        ? null
        : Math.round(time.activeMs / Math.max(1, Math.ceil((r.to - r.from) / DAY))),
    activeDays: time.days,
    sessions,
  };
}

function series(
  db: Database,
  f: VisitFilter,
  r: Range,
  maxIntervalMs: number,
  unit: BucketUnit,
  weekStartsOn: 0 | 1,
) {
  const bs = buckets(r.from, r.to, unit, f.timeZone, weekStartsOn);
  const json = JSON.stringify(bs.map((b) => [b.key, b.start, b.end]));
  const w = visitWhere({ ...f, from: null, to: null });
  // By time, whatever the filter: a bucket bounds the rows read, while a matching page or host can span all history.
  const visits = db
    .query<{ key: string; visits: number }, SqlParam[]>(
      `WITH ${BUCKETS}
       SELECT b.key, (SELECT count(*) FROM visits v INDEXED BY visits_user_time
                      WHERE ${w.sql} AND v.started_at >= b.start AND v.started_at < b.end) AS visits
       FROM b`,
    )
    .all(json, ...w.params);
  // Only the bucket's own bounds: with the range's as well, SQLite would seek the whole range per bucket.
  const iw = intervalsMatching(f, {
    sql: "ai.started_at < b.end AND ai.started_at > b.start - ? AND ai.ended_at > b.start",
    params: [maxIntervalMs],
  });
  // CROSS JOIN keeps the buckets outside: one index seek each.
  const time = db
    .query<{ key: string; activeMs: number | null; foregroundMs: number | null }, SqlParam[]>(
      `WITH ${BUCKETS}
       SELECT b.key,
         sum(CASE WHEN ai.state = 'active' THEN max(0, min(ai.ended_at, b.end) - max(ai.started_at, b.start)) END) AS activeMs,
         sum(CASE WHEN ai.state IN ('active', 'idle') THEN max(0, min(ai.ended_at, b.end) - max(ai.started_at, b.start)) END) AS foregroundMs
       FROM b CROSS JOIN activity_intervals ai ON ${iw.sql}
       GROUP BY b.key`,
    )
    .all(json, ...iw.params);
  const visitsByKey = new Map(visits.map((v) => [v.key, v.visits]));
  const timeByKey = new Map(time.map((t) => [t.key, t]));
  return {
    unit,
    items: bs.map((b) => ({
      key: b.key,
      start: b.start,
      end: b.end,
      visits: visitsByKey.get(b.key) ?? 0,
      activeMs: timeByKey.get(b.key)?.activeMs ?? 0,
      foregroundMs: timeByKey.get(b.key)?.foregroundMs ?? 0,
    })),
  };
}

/** Totals per host first: joining hosts, domains and categories to every visit costs more than the grouping. */
const hostTotals = (w: Where) =>
  `ht AS (SELECT v.host_id, sum(v.source != 'observed') AS visits, sum(v.active_ms) AS activeMs, sum(v.foreground_ms) AS foregroundMs
          FROM visits v WHERE ${w.sql} GROUP BY v.host_id)`;

/** A domain's icon: its main host's (apex or www) when known, else the newest of its other hosts. */
const domainIcon = (userId: string) =>
  `(SELECT hi.url FROM host_icons hi JOIN hosts ih ON ih.id = hi.host_id
    WHERE hi.user_id = ${userId} AND ih.domain_id = d.id
    ORDER BY ih.hostname IN (d.name, 'www.' || d.name) DESC, hi.updated_at DESC LIMIT 1)`;

function topDomains(
  db: Database,
  f: VisitFilter,
  r: Range,
  by: "visits" | "active",
  limit: number,
) {
  const w = visitWhere({ ...f, from: r.from, to: r.to }, { includeObserved: true });
  return db
    .query<
      {
        domain: string;
        visits: number;
        activeMs: number | null;
        foregroundMs: number | null;
        categoryId: number | null;
        category: string | null;
        categoryColor: string | null;
        faviconUrl: string | null;
      },
      SqlParam[]
    >(
      `WITH ${hostTotals(w)}
       SELECT d.name AS domain, sum(ht.visits) AS visits, sum(ht.activeMs) AS activeMs, sum(ht.foregroundMs) AS foregroundMs,
         c.id AS categoryId, c.name AS category, c.color AS categoryColor, ${domainIcon("?")} AS faviconUrl
       FROM ht JOIN hosts h ON h.id = ht.host_id JOIN domains d ON d.id = h.domain_id
       LEFT JOIN domain_categories dc ON dc.user_id = ? AND dc.domain_id = d.id
       LEFT JOIN categories c ON c.id = dc.category_id
       GROUP BY d.id ORDER BY ${by === "active" ? "activeMs" : "visits"} DESC LIMIT ?`,
    )
    .all(...w.params, f.userId, f.userId, limit);
}

/** Sites ranked by host, whatever URL detail is recorded; a site is named by its host, never by a page title. */
function topHosts(db: Database, f: VisitFilter, r: Range, by: "visits" | "active", limit: number) {
  const w = visitWhere({ ...f, from: r.from, to: r.to }, { includeObserved: true });
  const order = by === "active" ? "activeMs" : "visits";
  return db
    .query<
      { host: string; visits: number; activeMs: number | null; faviconUrl: string | null },
      SqlParam[]
    >(
      `WITH top AS (
         SELECT v.host_id, sum(v.source != 'observed') AS visits, sum(v.active_ms) AS activeMs
         FROM visits v WHERE ${w.sql} GROUP BY v.host_id ORDER BY ${order} DESC LIMIT ?)
       SELECT h.hostname AS host, top.visits, top.activeMs, hi.url AS faviconUrl
       FROM top JOIN hosts h ON h.id = top.host_id
       LEFT JOIN host_icons hi ON hi.user_id = ? AND hi.host_id = top.host_id
       ORDER BY ${order} DESC, h.hostname`,
    )
    .all(...w.params, limit, f.userId);
}

function heatmap(db: Database, f: VisitFilter, r: Range, maxIntervalMs: number) {
  const segs = JSON.stringify(
    offsetSegments(r.from, r.to, f.timeZone).map((s) => [s.start, s.end, s.offset]),
  );
  const w = visitWhere({ ...f, from: r.from, to: r.to });
  const local = "(v.started_at + s.offset)";
  // CROSS JOIN: one index seek per offset segment, instead of scanning the segments for every visit.
  const visits = db
    .query<{ weekday: number; hour: number; visits: number }, SqlParam[]>(
      `WITH ${SEGMENTS}
       SELECT ${weekdaySql(local)} AS weekday, ${hourSql(local)} AS hour, count(*) AS visits
       FROM s CROSS JOIN visits v ON v.started_at >= s.start AND v.started_at < s.end AND ${w.sql}
       GROUP BY weekday, hour`,
    )
    .all(segs, ...w.params);
  const iw = intervalWhere(f, r, maxIntervalMs);
  const localI = "(ai.started_at + s.offset)";
  const active = db
    .query<{ weekday: number; hour: number; activeMs: number }, SqlParam[]>(
      `WITH ${SEGMENTS}
       SELECT ${weekdaySql(localI)} AS weekday, ${hourSql(localI)} AS hour, sum(ai.ended_at - ai.started_at) AS activeMs
       FROM s CROSS JOIN activity_intervals ai ON ai.started_at >= s.start AND ai.started_at < s.end
         AND ai.state = 'active' AND ${iw.sql}
       GROUP BY weekday, hour`,
    )
    .all(segs, ...iw.params);
  return { visits, active };
}

function byDimension(
  db: Database,
  f: VisitFilter,
  r: Range,
  dim: "device" | "profile" | "browser",
) {
  const w = visitWhere({ ...f, from: r.from, to: r.to }, { includeObserved: true });
  const key = dim === "device" ? "dv.id" : dim === "profile" ? "bp.id" : "bp.browser";
  const label =
    dim === "device" ? "dv.name" : dim === "profile" ? "dv.name || ' · ' || bp.name" : "bp.browser";
  return db
    .query<{ key: string; label: string; visits: number; activeMs: number | null }, SqlParam[]>(
      `WITH pt AS (SELECT v.profile_id, sum(v.source != 'observed') AS visits, sum(v.active_ms) AS activeMs
                   FROM visits v WHERE ${w.sql} GROUP BY v.profile_id)
       SELECT ${key} AS key, ${label} AS label, sum(pt.visits) AS visits, sum(pt.activeMs) AS activeMs
       FROM pt JOIN browser_profiles bp ON bp.id = pt.profile_id JOIN devices dv ON dv.id = bp.device_id
       GROUP BY ${key} ORDER BY visits DESC`,
    )
    .all(...w.params);
}

function byCategory(db: Database, f: VisitFilter, r: Range) {
  const w = visitWhere({ ...f, from: r.from, to: r.to }, { includeObserved: true });
  return db
    .query<
      {
        categoryId: number | null;
        name: string | null;
        color: string | null;
        visits: number;
        activeMs: number | null;
      },
      SqlParam[]
    >(
      `WITH ${hostTotals(w)}
       SELECT c.id AS categoryId, c.name, c.color, sum(ht.visits) AS visits, sum(ht.activeMs) AS activeMs
       FROM ht JOIN hosts h ON h.id = ht.host_id
       LEFT JOIN domain_categories dc ON dc.user_id = ? AND dc.domain_id = h.domain_id
       LEFT JOIN categories c ON c.id = dc.category_id
       GROUP BY c.id ORDER BY visits DESC`,
    )
    .all(...w.params, f.userId);
}

/** Domains visited in the range are "returning" if visited before it, else "new". */
function newVsReturning(db: Database, f: VisitFilter, r: Range) {
  const w = visitWhere({ ...f, from: r.from, to: r.to });
  // Per domain, one seek per host in visits(host_id, user_id, started_at) instead of reading all visits.
  return one<{ newDomains: number; returningDomains: number }>(
    db,
    `WITH inrange AS (SELECT DISTINCT h.domain_id FROM visits v JOIN hosts h ON h.id = v.host_id WHERE ${w.sql}),
     marked AS (
       SELECT EXISTS (SELECT 1 FROM hosts h2 CROSS JOIN visits v2 ON v2.user_id = ? AND v2.host_id = h2.id
                        AND v2.started_at < ? AND v2.source != 'observed'
                      WHERE h2.domain_id = i.domain_id) AS seen
       FROM inrange i)
     SELECT coalesce(sum(NOT seen), 0) AS newDomains, coalesce(sum(seen), 0) AS returningDomains FROM marked`,
    [...w.params, f.userId, r.from],
  );
}

function revisits(db: Database, f: VisitFilter, r: Range) {
  const w = visitWhere({ ...f, from: r.from, to: r.to });
  return db
    .query<{ bucket: string; urls: number }, SqlParam[]>(
      `SELECT CASE WHEN n = 1 THEN '1' WHEN n <= 3 THEN '2-3' WHEN n <= 10 THEN '4-10' ELSE '11+' END AS bucket, count(*) AS urls
       FROM (SELECT count(*) AS n FROM visits v WHERE ${w.sql} GROUP BY v.url_id)
       GROUP BY bucket ORDER BY min(n)`,
    )
    .all(...w.params);
}

const StatsQuery = {
  ...FilterQuery,
};

export function statsRoutes(ctx: AppContext) {
  const maxIntervalMs = ctx.config.maxIntervalMs;
  const prefsOf = (userId: number) => getPreferences(ctx.db, userId);
  const weekStart = (userId: number, override: number | undefined): 0 | 1 => {
    if (override === 0 || override === 1) return override;
    return prefsOf(userId).weekStart === "sun" ? 0 : 1;
  };

  return new Elysia({ prefix: "/stats" })
    .use(sessionGuard(ctx))
    .get(
      "/summary",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return summary(
          ctx.db,
          f,
          range(ctx.db, f, ctx.now()),
          maxIntervalMs,
          prefsOf(session.userId).sessionGapMinutes * 60_000,
        );
      },
      { query: t.Object(StatsQuery) },
    )
    .get(
      "/compare",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        const r = range(ctx.db, f, ctx.now());
        const gap = prefsOf(session.userId).sessionGapMinutes * 60_000;
        const previous = { from: r.from - (r.to - r.from), to: r.from };
        return {
          current: summary(ctx.db, f, r, maxIntervalMs, gap),
          previous: summary(ctx.db, f, previous, maxIntervalMs, gap),
          previousRange: previous,
        };
      },
      { query: t.Object(StatsQuery) },
    )
    .get(
      "/series",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return series(
          ctx.db,
          f,
          range(ctx.db, f, ctx.now()),
          maxIntervalMs,
          query.unit ?? "day",
          weekStart(session.userId, query.weekStartsOn),
        );
      },
      {
        query: t.Object({
          ...StatsQuery,
          unit: t.Optional(
            t.UnionEnum(["day", "hour", "week", "month", "year"], { default: "day" }),
          ),
          weekStartsOn: t.Optional(t.Numeric({ minimum: 0, maximum: 1 })),
        }),
      },
    )
    .get(
      "/top-domains",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return {
          items: topDomains(
            ctx.db,
            f,
            range(ctx.db, f, ctx.now()),
            query.by ?? "visits",
            query.limit ?? 20,
          ),
        };
      },
      {
        query: t.Object({
          ...StatsQuery,
          by: t.Optional(t.UnionEnum(["visits", "active"], { default: "visits" })),
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
        }),
      },
    )
    .get(
      "/top-hosts",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return {
          items: topHosts(
            ctx.db,
            f,
            range(ctx.db, f, ctx.now()),
            query.by ?? "visits",
            query.limit ?? 20,
          ),
        };
      },
      {
        query: t.Object({
          ...StatsQuery,
          by: t.Optional(t.UnionEnum(["visits", "active"], { default: "visits" })),
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 100 })),
        }),
      },
    )
    .get(
      "/heatmap",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return heatmap(ctx.db, f, range(ctx.db, f, ctx.now()), maxIntervalMs);
      },
      { query: t.Object(StatsQuery) },
    )
    .get(
      "/devices",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return { items: byDimension(ctx.db, f, range(ctx.db, f, ctx.now()), query.by ?? "device") };
      },
      {
        query: t.Object({
          ...StatsQuery,
          by: t.Optional(t.UnionEnum(["device", "profile", "browser"], { default: "device" })),
        }),
      },
    )
    .get(
      "/categories",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return { items: byCategory(ctx.db, f, range(ctx.db, f, ctx.now())) };
      },
      { query: t.Object(StatsQuery) },
    )
    .get(
      "/new-vs-returning",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return newVsReturning(ctx.db, f, range(ctx.db, f, ctx.now()));
      },
      { query: t.Object(StatsQuery) },
    )
    .get(
      "/revisits",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        return { items: revisits(ctx.db, f, range(ctx.db, f, ctx.now())) };
      },
      { query: t.Object(StatsQuery) },
    )
    .get(
      "/sessions",
      ({ session, query }) => {
        const f = filterOf(session.userId, query);
        const r = range(ctx.db, f, ctx.now());
        const items = activitySessions(
          ctx.db,
          f,
          r,
          maxIntervalMs,
          prefsOf(session.userId).sessionGapMinutes * 60_000,
        ).slice(0, query.limit ?? 200);
        const visitsIn = (start: number, end: number) => {
          // The session end is inclusive: a visit starting at the last interval's end still belongs to it.
          const w = visitWhere({ ...f, from: start, to: end + 1 });
          return ctx.db
            .query<{ visits: number; domains: string | null }, SqlParam[]>(
              `SELECT count(*) AS visits, (SELECT group_concat(name) FROM (
                  SELECT d.name, count(*) AS n FROM visits v JOIN hosts h ON h.id = v.host_id JOIN domains d ON d.id = h.domain_id
                  WHERE ${w.sql} GROUP BY d.id ORDER BY n DESC LIMIT 3)) AS domains
               FROM visits v WHERE ${w.sql}`,
            )
            .get(...w.params, ...w.params);
        };
        return {
          items: items.map((s) => {
            const v = visitsIn(s.start, s.end);
            return {
              start: s.start,
              end: s.end,
              foregroundMs: s.foregroundMs,
              activeMs: s.activeMs,
              profileIds: s.profileIds,
              visits: v?.visits ?? 0,
              topDomains: v?.domains ? v.domains.split(",") : [],
            };
          }),
        };
      },
      {
        query: t.Object({
          ...StatsQuery,
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 1000 })),
        }),
      },
    )
    .get(
      "/timeline",
      ({ session, query, status }) => {
        const f = filterOf(session.userId, query);
        const r = range(ctx.db, f, ctx.now());
        if (r.to - r.from > MAX_TIMELINE_SPAN) return status(400, { code: "range_too_large" });
        const w = visitWhere({ ...f, from: r.from, to: r.to });
        const iw = intervalWhere(f, r, maxIntervalMs);
        const gaps = ctx.db
          .query<
            { start: number; end: number; cause: string; profileId: number },
            [number, number, number]
          >(
            "SELECT started_at AS start, ended_at AS end, cause, profile_id AS profileId FROM gaps WHERE user_id = ? AND started_at < ? AND ended_at > ? ORDER BY started_at",
          )
          .all(session.userId, r.to, r.from);
        const browserSessions = ctx.db
          .query<
            { start: number; end: number | null; profileId: number; endReason: string | null },
            [number, number, number]
          >(
            `SELECT s.started_at AS start, s.ended_at AS end, s.profile_id AS profileId, s.end_reason AS endReason
             FROM browser_sessions s JOIN browser_profiles bp ON bp.id = s.profile_id
             WHERE bp.user_id = ? AND s.started_at < ? AND coalesce(s.ended_at, ?2) > ? ORDER BY s.started_at`,
          )
          .all(session.userId, r.to, r.from);

        if (query.resolution !== undefined) {
          const step = query.resolution;
          const starts = ctx.db
            .query<{ start: number; profileId: number; domain: string }, SqlParam[]>(
              `SELECT v.started_at AS start, v.profile_id AS profileId, d.name AS domain
               FROM visits v JOIN hosts h ON h.id = v.host_id JOIN domains d ON d.id = h.domain_id
               WHERE ${w.sql} ORDER BY v.started_at`,
            )
            .all(...w.params);
          const spans = ctx.db
            .query<{ start: number; end: number; state: string; profileId: number }, SqlParam[]>(
              `SELECT ai.started_at AS start, ai.ended_at AS end, ai.state, ai.profile_id AS profileId
               FROM activity_intervals ai WHERE ${iw.sql} ORDER BY ai.started_at`,
            )
            .all(...iw.params);
          return {
            detail: "grouped" as const,
            range: r,
            resolution: step,
            visitGroups: groupVisits(starts, step),
            activitySegments: activitySegments(spans, r.from, r.to, step),
            gaps,
            browserSessions,
          };
        }

        const LIMIT = 5000;
        const visits = ctx.db
          .query<
            {
              id: number;
              start: number;
              end: number | null;
              profileId: number;
              title: string;
              domain: string;
              source: string;
            },
            SqlParam[]
          >(
            `SELECT v.id, v.started_at AS start, v.ended_at AS end, v.profile_id AS profileId, ti.text AS title, d.name AS domain, v.source
             FROM visits v JOIN pages p ON p.id = v.page_id JOIN titles ti ON ti.id = p.title_id
             JOIN hosts h ON h.id = v.host_id JOIN domains d ON d.id = h.domain_id
             WHERE ${w.sql} ORDER BY v.started_at LIMIT ${LIMIT + 1}`,
          )
          .all(...w.params);
        const intervals = ctx.db
          .query<
            {
              start: number;
              end: number;
              state: string;
              profileId: number;
              visitId: number | null;
            },
            SqlParam[]
          >(
            `SELECT ai.started_at AS start, ai.ended_at AS end, ai.state, ai.profile_id AS profileId, ai.visit_id AS visitId
             FROM activity_intervals ai WHERE ${iw.sql} ORDER BY ai.started_at LIMIT ${LIMIT * 2 + 1}`,
          )
          .all(...iw.params);
        return {
          detail: "visits" as const,
          range: r,
          visits: visits.slice(0, LIMIT),
          truncated: visits.length > LIMIT,
          intervals: intervals.slice(0, LIMIT * 2),
          intervalsTruncated: intervals.length > LIMIT * 2,
          gaps,
          browserSessions,
        };
      },
      {
        query: t.Object({
          ...StatsQuery,
          /** Groups visits and activity into steps of this length (ms) instead of listing each one. */
          resolution: t.Optional(t.Integer({ minimum: 60_000, maximum: DAY })),
        }),
      },
    )
    .get(
      "/domain/:domain",
      ({ session, params, query, status }) => {
        const domain = ctx.db
          .query<{ id: number }, [string]>("SELECT id FROM domains WHERE name = ?")
          .get(params.domain.toLowerCase());
        if (!domain) return status(404, { code: "not_found" });
        const f = filterOf(session.userId, {
          ...query,
          q: `${query.q ?? ""} domain:${params.domain}`.trim(),
        });
        const r = range(ctx.db, f, ctx.now());
        const ever = visitWhere({ ...f, from: null, to: null });
        const span = one<{ first: number | null; last: number | null }>(
          ctx.db,
          `SELECT min(v.started_at) AS first, max(v.started_at) AS last FROM visits v WHERE ${ever.sql}`,
          ever.params,
        );
        const w = visitWhere({ ...f, from: r.from, to: r.to });
        const totals = one<{
          visits: number;
          activeMs: number | null;
          pages: number;
          avgActive: number | null;
        }>(
          ctx.db,
          `SELECT count(*) AS visits, sum(v.active_ms) AS activeMs, count(DISTINCT v.url_id) AS pages, avg(v.active_ms) AS avgActive
           FROM visits v WHERE ${w.sql}`,
          w.params,
        );
        const recent = ctx.db
          .query<{ url: string; title: string; at: number }, SqlParam[]>(
            // The 20 visits first: a popular domain has too many to join every one before sorting.
            `SELECT u.url, ti.text AS title, v.started_at AS at
             FROM (SELECT v.id FROM visits v WHERE ${w.sql} ORDER BY v.started_at DESC LIMIT 20) recent
             JOIN visits v ON v.id = recent.id JOIN urls u ON u.id = v.url_id
             JOIN pages p ON p.id = v.page_id JOIN titles ti ON ti.id = p.title_id
             ORDER BY v.started_at DESC`,
          )
          .all(...w.params);
        const category = ctx.db
          .query<{ id: number; name: string; color: string; source: string }, [number, number]>(
            `SELECT c.id, c.name, c.color, dc.source FROM domain_categories dc JOIN categories c ON c.id = dc.category_id
             WHERE dc.user_id = ? AND dc.domain_id = ?`,
          )
          .get(session.userId, domain.id);
        const icon = ctx.db
          .query<{ url: string | null }, [number, number]>(
            `SELECT ${domainIcon("?")} AS url FROM domains d WHERE d.id = ?`,
          )
          .get(session.userId, domain.id);
        return {
          domain: params.domain.toLowerCase(),
          faviconUrl: icon?.url ?? null,
          firstVisit: span.first,
          lastVisit: span.last,
          visits: totals.visits,
          activeMs: totals.activeMs,
          uniquePages: totals.pages,
          avgVisitActiveMs: totals.avgActive === null ? null : Math.round(totals.avgActive),
          category: category ?? null,
          trend: series(
            ctx.db,
            f,
            r,
            maxIntervalMs,
            query.unit ?? "day",
            weekStart(session.userId, undefined),
          ),
          topHosts: topHosts(ctx.db, f, r, "visits", 20),
          recentPages: recent,
          devices: byDimension(ctx.db, f, r, "device"),
        };
      },
      {
        params: t.Object({ domain: t.String({ maxLength: 253 }) }),
        query: t.Object({
          ...StatsQuery,
          unit: t.Optional(t.UnionEnum(["day", "week", "month"], { default: "day" })),
        }),
      },
    );
}
