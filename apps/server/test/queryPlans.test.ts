import { describe, expect, test } from "bun:test";
import { Database, type SQLQueryBindings } from "bun:sqlite";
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
      expect(plan.some((d) => d.startsWith("SEARCH hi USING PRIMARY KEY"))).toBe(true);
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
      (sql) => sql.includes("json_each(?) b"),
    );
    for (const { sql, plan } of plans) {
      expect([sql, visitsScan(plan)]).toEqual([sql, false]);
      expect([sql, fullScan(plan, "ai")]).toEqual([sql, false]);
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
