import type { Database } from "bun:sqlite";
import {
  decodeCursor,
  encodeCursor,
  type ListedVisit,
  type VisitDetail,
  type VisitRow,
} from "@hb/shared/visits";
import {
  GROUP_EXPR,
  keysetAfter,
  SORT_EXPR,
  visitWhere,
  type GroupKey,
  type OrderCol,
  type SortKey,
  type SqlParam,
  type VisitFilter,
} from "./filters.ts";

type RawRow = Omit<VisitRow, "qualifiers" | "durationMs" | "groupKey"> & { qualifiers: string };

export const VISIT_COLUMNS = `
  v.id, v.started_at AS startedAt, v.ended_at AS endedAt, v.foreground_ms AS foregroundMs, v.active_ms AS activeMs,
  u.url, ti.text AS title, h.hostname AS host, d.name AS domain, dv.id AS deviceId, dv.name AS deviceName,
  bp.id AS profileId, bp.name AS profileName, bp.browser, v.session_id AS sessionId, v.transition, v.qualifiers,
  v.source, v.end_reason AS endReason, hi.url AS faviconUrl`;

export const VISIT_JOINS = `
  JOIN pages p ON p.id = v.page_id JOIN urls u ON u.id = v.url_id JOIN titles ti ON ti.id = p.title_id
  JOIN hosts h ON h.id = v.host_id JOIN domains d ON d.id = h.domain_id
  JOIN browser_profiles bp ON bp.id = v.profile_id JOIN devices dv ON dv.id = bp.device_id
  LEFT JOIN host_icons hi ON hi.user_id = v.user_id AND hi.host_id = v.host_id`;

type ListOptions = {
  filter: VisitFilter;
  sort: SortKey;
  dir: "asc" | "desc";
  group: GroupKey;
  limit: number;
  cursor: string | null;
  /** Only these visits: the live channel checks which changed visits a list shows. */
  ids?: readonly number[];
};

function orderColumns(o: Pick<ListOptions, "sort" | "dir" | "group">): OrderCol[] {
  const cols: OrderCol[] = [];
  if (o.group !== "none" && o.group !== "date")
    cols.push({ expr: GROUP_EXPR[o.group], dir: "asc" });
  cols.push({ expr: SORT_EXPR[o.sort].expr, dir: o.dir });
  cols.push({ expr: "v.id", dir: o.dir });
  return cols;
}

export function toVisitRow(r: RawRow, groupKey: string | null = null): VisitRow {
  return {
    ...r,
    qualifiers: r.qualifiers ? r.qualifiers.split(",") : [],
    durationMs: r.endedAt === null ? null : r.endedAt - r.startedAt,
    groupKey,
  };
}

/** Keyset pagination: the cursor holds the last row's order values, so deep pages cost the same as the first. */
export function listVisits(
  db: Database,
  o: ListOptions,
): { items: ListedVisit[]; nextCursor: string | null } {
  const where = visitWhere(o.filter);
  const cols = orderColumns(o);
  const conditions = [where.sql];
  const params: SqlParam[] = [...where.params];
  if (o.cursor) {
    const after = keysetAfter(cols, decodeCursor(o.cursor));
    conditions.push(after.sql);
    params.push(...after.params);
  }
  if (o.ids) {
    conditions.push("v.id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(o.ids));
  }
  const groupExpr = o.group === "none" || o.group === "date" ? null : GROUP_EXPR[o.group];
  // Ids first, joined after: joining every matching visit before sorting costs seconds.
  const pageSql = `
    SELECT v.id, ${SORT_EXPR[o.sort].expr} AS sortValue, ${groupExpr ?? "NULL"} AS groupValue
    FROM visits v
    WHERE ${conditions.join(" AND ")}
    ORDER BY ${cols.map((c) => `${c.expr} ${c.dir}`).join(", ")}
    LIMIT ?`;
  const { keys, rows } = db.transaction(() => {
    const keys = db
      .query<{ id: number; sortValue: SqlParam; groupValue: SqlParam }, SqlParam[]>(pageSql)
      .all(...params, o.limit + 1);
    const rows = db
      .query<RawRow, [string]>(
        `SELECT ${VISIT_COLUMNS} FROM visits v ${VISIT_JOINS} WHERE v.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(keys.slice(0, o.limit).map((k) => k.id)));
    return { keys, rows };
  })();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items = keys.slice(0, o.limit).map(({ id, sortValue, groupValue }) => {
    const r = byId.get(id);
    if (!r) throw new Error(`visit ${id} vanished inside a read transaction`);
    return {
      ...toVisitRow(r, groupValue === null || groupValue === undefined ? null : String(groupValue)),
      order: [...(groupExpr === null ? [] : [groupValue]), sortValue, id],
    };
  });
  const last = items.at(-1);
  return {
    items,
    nextCursor: keys.length > o.limit && last ? encodeCursor(last.order) : null,
  };
}

/** One visit with its title history and activity; null when the user has no such visit. */
export function visitDetail(db: Database, userId: number, id: number): VisitDetail | null {
  const row = db
    .query<Parameters<typeof toVisitRow>[0] & { openerVisitId: number | null }, [number, number]>(
      `SELECT ${VISIT_COLUMNS}, v.opener_visit_id AS openerVisitId FROM visits v ${VISIT_JOINS} WHERE v.id = ? AND v.user_id = ?`,
    )
    .get(id, userId);
  if (!row) return null;
  const titles = db
    .query<{ title: string; observedAt: number }, [number]>(
      "SELECT t.text AS title, s.observed_at AS observedAt FROM title_snapshots s JOIN titles t ON t.id = s.title_id WHERE s.visit_id = ? ORDER BY s.observed_at",
    )
    .all(row.id);
  const intervals = db
    .query<{ start: number; end: number; state: string }, [number]>(
      "SELECT started_at AS start, ended_at AS end, state FROM activity_intervals WHERE visit_id = ? ORDER BY started_at",
    )
    .all(row.id);
  const { openerVisitId, ...visit } = row;
  return { visit: toVisitRow(visit), openerVisitId, titles, intervals };
}

/** Deletes visits matching ids or a filter, tombstoning them so queued re-deliveries can't bring them back; returns the deleted ids. */
export function deleteVisits(
  db: Database,
  userId: number,
  target: { ids: number[] } | { filter: VisitFilter },
  now: number,
): number[] {
  const where =
    "ids" in target
      ? {
          sql: `v.user_id = ? AND v.id IN (SELECT value FROM json_each(?))`,
          params: [userId, JSON.stringify(target.ids)],
        }
      : visitWhere(target.filter);
  return db.transaction(() => {
    db.query<unknown, SqlParam[]>(
      `INSERT OR IGNORE INTO tombstones (profile_id, client_id, deleted_at)
       SELECT v.profile_id, v.client_id, ${Number(now)} FROM visits v WHERE ${where.sql}`,
    ).run(...where.params);
    return db
      .query<{ id: number }, SqlParam[]>(
        `DELETE FROM visits WHERE id IN (SELECT v.id FROM visits v WHERE ${where.sql}) RETURNING id`,
      )
      .all(...where.params)
      .map((r) => r.id);
  })();
}
