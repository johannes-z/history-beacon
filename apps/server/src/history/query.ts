import type { Database } from "bun:sqlite";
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

type VisitRow = {
  id: number;
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  foregroundMs: number | null;
  activeMs: number | null;
  url: string;
  title: string;
  host: string;
  domain: string;
  deviceId: number;
  deviceName: string;
  profileId: number;
  profileName: string;
  browser: string;
  sessionId: number | null;
  transition: string;
  qualifiers: string[];
  source: string;
  endReason: string | null;
  faviconUrl: string | null;
  groupKey: string | null;
};

type RawRow = Omit<VisitRow, "qualifiers" | "durationMs"> & {
  qualifiers: string;
  sortValue: SqlParam;
  groupValue: SqlParam;
};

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
  cursor: SqlParam[] | null;
};

function orderColumns(o: Pick<ListOptions, "sort" | "dir" | "group">): OrderCol[] {
  const cols: OrderCol[] = [];
  if (o.group !== "none" && o.group !== "date")
    cols.push({ expr: GROUP_EXPR[o.group], dir: "asc" });
  cols.push({ expr: SORT_EXPR[o.sort].expr, dir: o.dir });
  cols.push({ expr: "v.id", dir: o.dir });
  return cols;
}

export function toVisitRow(
  r: Omit<RawRow, "sortValue" | "groupValue" | "groupKey">,
  groupKey: string | null = null,
): VisitRow {
  return {
    ...r,
    qualifiers: r.qualifiers ? r.qualifiers.split(",") : [],
    durationMs: r.endedAt === null ? null : r.endedAt - r.startedAt,
    groupKey,
  };
}

/** Keyset pagination: the cursor holds the last row's order values, so deep pages cost the same as the first. */
export function listVisits(db: Database, o: ListOptions) {
  const where = visitWhere(o.filter);
  const cols = orderColumns(o);
  const conditions = [where.sql];
  const params: SqlParam[] = [...where.params];
  if (o.cursor) {
    const after = keysetAfter(cols, o.cursor);
    conditions.push(after.sql);
    params.push(...after.params);
  }
  const groupExpr = o.group !== "none" && o.group !== "date" ? GROUP_EXPR[o.group] : "NULL";
  const sql = `
    SELECT ${VISIT_COLUMNS}, ${SORT_EXPR[o.sort].expr} AS sortValue, ${groupExpr} AS groupValue
    FROM visits v ${VISIT_JOINS}
    WHERE ${conditions.join(" AND ")}
    ORDER BY ${cols.map((c) => `${c.expr} ${c.dir}`).join(", ")}
    LIMIT ?`;
  const rows = db.query<RawRow, SqlParam[]>(sql).all(...params, o.limit + 1);
  const page = rows.slice(0, o.limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > o.limit && last
      ? [...(groupExpr === "NULL" ? [] : [last.groupValue]), last.sortValue, last.id]
      : null;
  return {
    items: page.map(({ sortValue: _s, groupValue, ...r }) =>
      toVisitRow(r, groupValue === null || groupValue === undefined ? null : String(groupValue)),
    ),
    nextCursor: nextCursor ? Buffer.from(JSON.stringify(nextCursor)).toString("base64url") : null,
  };
}

export function decodeCursor(cursor: string | undefined): SqlParam[] | null {
  if (!cursor) return null;
  const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  if (
    !Array.isArray(parsed) ||
    parsed.some((v) => v !== null && typeof v !== "string" && typeof v !== "number")
  ) {
    throw new RangeError("invalid cursor");
  }
  return parsed;
}

/** Deletes visits matching ids or a filter, tombstoning them so queued re-deliveries can't bring them back. */
export function deleteVisits(
  db: Database,
  userId: number,
  target: { ids: number[] } | { filter: VisitFilter },
  now: number,
) {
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
    const r = db
      .query<unknown, SqlParam[]>(
        `DELETE FROM visits WHERE id IN (SELECT v.id FROM visits v WHERE ${where.sql})`,
      )
      .run(...where.params);
    return r.changes;
  })();
}
