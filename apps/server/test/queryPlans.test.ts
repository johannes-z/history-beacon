import { describe, expect, test } from "bun:test";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { encodeCursor } from "@hb/shared/visits";
import { ev, setup, T0 } from "./helpers.ts";

/** Records every statement the routes prepare, so the real SQL can be EXPLAINed. */
class RecordingDatabase extends Database {
  readonly statements = new Set<string>();
  override query<R, P extends SQLQueryBindings | SQLQueryBindings[]>(sql: string) {
    this.statements.add(sql);
    return super.query<R, P>(sql);
  }
}

async function recorded() {
  const db = new RecordingDatabase(":memory:", { strict: true });
  db.run("PRAGMA foreign_keys = ON");
  const env = setup({ db });
  const { user, syncCode } = env.user();
  const key = await env.join(syncCode);
  await env.send(key, [
    ev.sessionStart("s1", T0),
    ev.visit("v1", T0, "https://github.com/a", { title: "Fix build" }),
    ev.interval(T0, T0 + 1000, "active", "v1"),
  ]);
  const s = env.session(user.id);
  /** Runs a request and returns the query plans of the statements it prepared that match `pick`. */
  const plansOf = async (path: string, pick: (sql: string) => boolean) => {
    db.statements.clear();
    const res = await s.get(path);
    expect([path, res.status]).toEqual([path, 200]);
    const plans = [...db.statements].filter(pick).map((sql) => ({
      sql,
      plan: db
        .prepare<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => r.detail),
    }));
    expect(plans.length).toBeGreaterThan(0);
    return plans;
  };
  return { plansOf };
}

const fullScan = (plan: string[], table: string) =>
  plan.some(
    (d) =>
      new RegExp(`^SCAN ${table}( |$)`).test(d) || d.startsWith(`SCAN ${table} USING COVERING`),
  );
const visitsScan = (plan: string[]) => plan.some((d) => /^SCAN (v|visits|v2)( |$)/.test(d));

describe("query plans", () => {
  test("history list uses visits(user_id, started_at DESC, id)", async () => {
    const { plansOf } = await recorded();
    for (const { plan } of await plansOf(
      "/api/v1/visits",
      (sql) => sql.includes("LIMIT ?") && sql.includes("FROM visits v"),
    )) {
      expect(plan.some((d) => d.includes("visits_user_time"))).toBe(true);
      expect(visitsScan(plan)).toBe(false);
      // Only ties on started_at are sorted (index has `id` ascending); the rows come in index order.
      expect(plan.some((d) => d === "USE TEMP B-TREE FOR ORDER BY")).toBe(false);
    }
    // Only the page's rows are joined, each looked up by id.
    for (const { plan } of await plansOf(
      "/api/v1/visits",
      (sql) =>
        sql.includes("FROM visits v") &&
        sql.includes("WHERE v.id IN (SELECT value FROM json_each(?))"),
    )) {
      expect(plan.some((d) => d.startsWith("SEARCH v USING INTEGER PRIMARY KEY"))).toBe(true);
      expect(plan.some((d) => d.startsWith("SEARCH hi USING PRIMARY KEY"))).toBe(true);
    }
  });

  test("sorting by another column sorts ids, not joined rows", async () => {
    const { plansOf } = await recorded();
    for (const { sql } of await plansOf(
      "/api/v1/visits?sort=title&group=domain",
      (sql) => sql.includes("LIMIT ?") && sql.includes("FROM visits v"),
    )) {
      expect(sql).not.toContain("JOIN urls");
      expect(sql).not.toContain("host_icons");
    }
  });

  test("a deep page seeks to its cursor in the index", async () => {
    const { plansOf } = await recorded();
    const cursor = encodeCursor([T0, 1]);
    for (const { plan } of await plansOf(
      `/api/v1/visits?cursor=${cursor}`,
      (sql) => sql.includes("LIMIT ?") && sql.includes("FROM visits v"),
    )) {
      expect(plan.some((d) => d.includes("visits_user_time (user_id=? AND started_at<?)"))).toBe(
        true,
      );
    }
  });

  test("search goes through the FTS index and the per-user index, never a full visits scan", async () => {
    const { plansOf } = await recorded();
    const plans = await plansOf("/api/v1/visits?q=build", (sql) => sql.includes("pages_fts MATCH"));
    for (const { plan } of plans) {
      expect(plan.some((d) => d.includes("VIRTUAL TABLE INDEX"))).toBe(true);
      expect(visitsScan(plan)).toBe(false);
    }
    const domain = await plansOf("/api/v1/visits?q=domain:github.com", (sql) =>
      sql.includes("FROM hosts WHERE hostname"),
    );
    for (const { plan } of domain) expect(visitsScan(plan)).toBe(false);
  });

  test("stats summary uses the per-user indexes on visits and intervals", async () => {
    const { plansOf } = await recorded();
    const plans = await plansOf(
      `/api/v1/stats/summary?from=${T0 - 1000}&to=${T0 + 3_600_000}`,
      (sql) => sql.includes("FROM visits v WHERE") || sql.includes("FROM activity_intervals ai"),
    );
    for (const { sql, plan } of plans) {
      expect([sql, visitsScan(plan)]).toEqual([sql, false]);
      expect([sql, fullScan(plan, "ai")]).toEqual([sql, false]);
    }
    expect(plans.some((p) => p.plan.some((d) => d.includes("activity_intervals_user_time")))).toBe(
      true,
    );
    expect(plans.some((p) => p.plan.some((d) => d.includes("visits_user_time")))).toBe(true);
  });

  test("stats series looks up visits per bucket by index", async () => {
    const { plansOf } = await recorded();
    const plans = await plansOf(
      `/api/v1/stats/series?from=${T0 - 86_400_000}&to=${T0 + 3_600_000}`,
      (sql) => sql.includes("FROM json_each(?)") && sql.includes("FROM b"),
    );
    expect(plans.length).toBe(2);
    for (const { sql, plan } of plans) {
      expect([sql, visitsScan(plan)]).toEqual([sql, false]);
      expect([sql, fullScan(plan, "ai")]).toEqual([sql, false]);
      // Buckets outside, each seeking only its own slice of rows.
      const buckets = plan.findIndex((d) => d.startsWith("SCAN b"));
      const seek = plan.findIndex((d) => /^SEARCH (v|ai) /.test(d));
      expect([sql, buckets >= 0 && buckets < seek]).toEqual([sql, true]);
    }
    const time = plans.find((p) => p.sql.includes("activity_intervals ai"));
    expect(time?.sql).not.toContain("ai.started_at < ? AND");
  });

  test("stats series counts filtered visits per bucket by time, not per matching page", async () => {
    const { plansOf } = await recorded();
    const plans = await plansOf(
      `/api/v1/stats/series?from=${T0 - 86_400_000}&to=${T0 + 3_600_000}&q=build`,
      (sql) => sql.includes("FROM b") && sql.includes("count(*) FROM visits v"),
    );
    for (const { plan } of plans) {
      expect(
        plan.some((d) =>
          d.includes("visits_user_time (user_id=? AND started_at>? AND started_at<?)"),
        ),
      ).toBe(true);
    }
  });

  test("interval lookups are bounded on both sides of the index range", async () => {
    const { plansOf } = await recorded();
    for (const path of ["summary", "heatmap", "sessions"]) {
      const plans = await plansOf(
        `/api/v1/stats/${path}?from=${T0 - 1000}&to=${T0 + 3_600_000}`,
        (sql) =>
          sql.includes("FROM activity_intervals ai") || sql.includes("JOIN activity_intervals ai"),
      );
      for (const { sql, plan } of plans) {
        expect([
          sql,
          plan.some((d) => d.includes("(user_id=? AND started_at>? AND started_at<?)")),
        ]).toEqual([sql, true]);
      }
    }
  });

  test("with a search query, intervals are still read by time, the matching visits only probed", async () => {
    const { plansOf } = await recorded();
    for (const path of ["series", "summary", "heatmap"]) {
      const plans = await plansOf(
        `/api/v1/stats/${path}?from=${T0 - 1000}&to=${T0 + 3_600_000}&q=build`,
        (sql) => sql.includes("activity_intervals ai"),
      );
      for (const { sql, plan } of plans) {
        expect([sql, plan.some((d) => d.includes("activity_intervals_visit"))]).toEqual([
          sql,
          false,
        ]);
        expect([sql, plan.some((d) => d.includes("activity_intervals_user_time"))]).toEqual([
          sql,
          true,
        ]);
      }
    }
  });

  test("new vs returning checks earlier visits per host, not by reading all earlier visits", async () => {
    const { plansOf } = await recorded();
    const [first] = await plansOf(
      `/api/v1/stats/new-vs-returning?from=${T0 - 1000}&to=${T0 + 3_600_000}`,
      (sql) => sql.includes("WITH inrange"),
    );
    expect(
      first?.plan.some((d) =>
        d.includes("visits_host_user_time (host_id=? AND user_id=? AND started_at<?)"),
      ),
    ).toBe(true);
  });

  test("the data export pages through intervals by id, without sorting them per page", async () => {
    const { plansOf } = await recorded();
    for (const { plan } of await plansOf("/api/v1/data/export", (sql) =>
      sql.includes("ORDER BY ai.id"),
    )) {
      expect(plan.some((d) => d.startsWith("SEARCH ai USING INTEGER PRIMARY KEY (rowid>?)"))).toBe(
        true,
      );
      expect(plan).not.toContain("USE TEMP B-TREE FOR ORDER BY");
    }
  });

  test("open tabs use the partial open-visits index", async () => {
    const { plansOf } = await recorded();
    const plans = await plansOf("/api/v1/tabs/open", (sql) => sql.includes("v.ended_at IS NULL"));
    for (const { plan } of plans) {
      expect(plan.some((d) => d.includes("visits_open"))).toBe(true);
      expect(visitsScan(plan)).toBe(false);
    }
  });
});
