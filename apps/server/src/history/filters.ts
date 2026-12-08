import { parseLocalDateTime } from "@hb/shared/format";
import { parseSearch, WEEKDAYS, type SearchError, type SearchTerm } from "@hb/shared/search";
import type { Group as GroupKey, Sort as SortKey } from "@hb/shared/visits";
import { hourSql, offsetSegments, weekdaySql } from "../stats/buckets.ts";

export type SqlParam = string | number | null;
export type Where = { sql: string; params: SqlParam[] };

export type VisitFilter = {
  userId: number;
  q: string;
  from: number | null;
  to: number | null;
  timeZone: string;
};

function validTimeZone(tz: string | undefined): string {
  if (!tz) return "UTC";
  // Throws RangeError for unknown zones; mapped to 400 by the error handler.
  return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
}

export function filterOf(
  userId: number,
  q: { q?: string; from?: number; to?: number; tz?: string },
): VisitFilter {
  return {
    userId,
    q: q.q ?? "",
    from: q.from ?? null,
    to: q.to ?? null,
    timeZone: validTimeZone(q.tz),
  };
}

export class SearchSyntaxError extends Error {
  constructor(readonly errors: SearchError[]) {
    super("search syntax error");
  }
}

/** FTS5 string literal: the term is quoted, so operators in user input are inert. */
function ftsString(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

function likeContains(value: string) {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`;
}

function likePrefix(value: string) {
  return `${value.replace(/[\\%_]/g, "\\$&")}%`;
}

const MIN_TRIGRAM = 3;
// Chrome's first release: no history is older, so an all-time search needs no offsets before it.
// shortcut: an all-time weekday:/hour: search samples offsets back to 2008 (~15 ms per query), cache segments per zone once that shows in request timings
const CHROME_RELEASE = Date.UTC(2008, 8, 2);

/** The visit's start in the user's zone, from the same offset segments the heatmap buckets by. */
function localStart(f: VisitFilter): Where {
  const segments = offsetSegments(f.from ?? CHROME_RELEASE, f.to ?? Date.now(), f.timeZone);
  const bounded = segments.slice(0, -1);
  const offset = bounded.length
    ? `CASE ${bounded.map(() => "WHEN v.started_at < ? THEN ?").join(" ")} ELSE ? END`
    : "?";
  return {
    sql: `(v.started_at + ${offset})`,
    params: [
      ...bounded.flatMap((s) => [s.end, s.offset]),
      ...segments.slice(-1).map((s) => s.offset),
    ],
  };
}

/** One SQL predicate over `v` (visits) per term; every value is a bound parameter. */
function termSql(t: SearchTerm, f: VisitFilter, local: () => Where): Where {
  const fts = (column: "title" | "url" | null, value: string): Where => {
    if (value.length >= MIN_TRIGRAM) {
      return {
        sql: "v.page_id IN (SELECT rowid FROM pages_fts WHERE pages_fts MATCH ?)",
        params: [column ? `${column} : ${ftsString(value)}` : ftsString(value)],
      };
    }
    // Trigrams need 3 characters; shorter terms fall back to LIKE.
    const like = likeContains(value);
    const pageIds =
      "SELECT p.id FROM pages p JOIN titles ti ON ti.id = p.title_id JOIN urls u ON u.id = p.url_id WHERE";
    if (column === "url")
      return { sql: `v.page_id IN (${pageIds} u.url LIKE ? ESCAPE '\\')`, params: [like] };
    if (column === "title")
      return { sql: `v.page_id IN (${pageIds} ti.text LIKE ? ESCAPE '\\')`, params: [like] };
    return {
      sql: `v.page_id IN (${pageIds} (ti.text LIKE ? ESCAPE '\\' OR u.url LIKE ? ESCAPE '\\'))`,
      params: [like, like],
    };
  };

  switch (t.kind) {
    case "text":
      return fts(null, t.value);
    case "title":
      return fts("title", t.value);
    case "url":
      return fts("url", t.value);
    case "domain": {
      const v = t.value.toLowerCase();
      return {
        sql: "v.host_id IN (SELECT id FROM hosts WHERE hostname = ? OR hostname LIKE ? ESCAPE '\\')",
        params: [v, `%.${v.replace(/[\\%_]/g, "\\$&")}`],
      };
    }
    case "host":
      return {
        sql: "v.host_id IN (SELECT id FROM hosts WHERE hostname = ?)",
        params: [t.value.toLowerCase()],
      };
    case "device":
      return {
        sql: `v.profile_id IN (SELECT bp.id FROM browser_profiles bp JOIN devices d ON d.id = bp.device_id
               WHERE d.user_id = ? AND (d.name LIKE ? ESCAPE '\\'
                 OR d.id IN (SELECT device_id FROM device_aliases WHERE name LIKE ? ESCAPE '\\')))`,
        params: [f.userId, likePrefix(t.value), likePrefix(t.value)],
      };
    case "profile":
      return {
        sql: "v.profile_id IN (SELECT id FROM browser_profiles WHERE user_id = ? AND name LIKE ? ESCAPE '\\')",
        params: [f.userId, likePrefix(t.value)],
      };
    case "browser":
      return {
        sql: "v.profile_id IN (SELECT id FROM browser_profiles WHERE user_id = ? AND browser = ?)",
        params: [f.userId, t.value],
      };
    case "category":
      return {
        sql: `v.host_id IN (SELECT h.id FROM hosts h JOIN domain_categories dc ON dc.domain_id = h.domain_id AND dc.user_id = ?
               JOIN categories c ON c.id = dc.category_id WHERE c.name LIKE ? ESCAPE '\\')`,
        params: [f.userId, likePrefix(t.value)],
      };
    case "type":
      return { sql: "v.transition = ?", params: [t.value] };
    case "source":
      return t.value === "live"
        ? { sql: "v.source IN ('navigation', 'observed')", params: [] }
        : { sql: "v.source = ?", params: [t.value] };
    case "duration":
      return { sql: `v.active_ms ${t.op} ?`, params: [t.ms] };
    case "after":
    case "before": {
      const at = parseLocalDateTime(t.value, f.timeZone);
      if (at === null) return { sql: "0", params: [] };
      return { sql: t.kind === "after" ? "v.started_at >= ?" : "v.started_at < ?", params: [at] };
    }
    case "weekday": {
      const l = local();
      return { sql: `${weekdaySql(l.sql)} = ?`, params: [...l.params, WEEKDAYS.indexOf(t.value)] };
    }
    case "hour": {
      const l = local();
      return { sql: `${hourSql(l.sql)} = ?`, params: [...l.params, t.hour] };
    }
  }
}

/**
 * Terms are ANDed; repeated positive terms with the same key are ORed (multi-select filters).
 * "observed" visits (tabs found open at startup) carry time but are not shown as history entries.
 */
export function visitWhere(f: VisitFilter, opts: { includeObserved?: boolean } = {}): Where {
  const parsed = parseSearch(f.q);
  if (parsed.errors.length) throw new SearchSyntaxError(parsed.errors);
  const parts: string[] = opts.includeObserved
    ? ["v.user_id = ?"]
    : ["v.user_id = ?", "v.source != 'observed'"];
  const params: SqlParam[] = [f.userId];
  if (f.from !== null) {
    parts.push("v.started_at >= ?");
    params.push(f.from);
  }
  if (f.to !== null) {
    parts.push("v.started_at < ?");
    params.push(f.to);
  }
  const orKeys = new Set([
    "domain",
    "host",
    "device",
    "profile",
    "browser",
    "category",
    "type",
    "source",
    "weekday",
    "hour",
  ]);
  let localSql: Where | undefined;
  const local = () => (localSql ??= localStart(f));
  const groups = new Map<string, Where[]>();
  for (const t of parsed.terms) {
    const w = termSql(t, f, local);
    if (t.negated) {
      parts.push(`NOT (${w.sql})`);
      params.push(...w.params);
    } else if (orKeys.has(t.kind)) {
      groups.set(t.kind, [...(groups.get(t.kind) ?? []), w]);
    } else {
      parts.push(w.sql);
      params.push(...w.params);
    }
  }
  for (const ws of groups.values()) {
    parts.push(`(${ws.map((w) => `(${w.sql})`).join(" OR ")})`);
    for (const w of ws) params.push(...w.params);
  }
  return { sql: parts.join(" AND "), params };
}

export type { GroupKey, SortKey };

export const SORT_EXPR: Record<SortKey, { expr: string; numeric: boolean }> = {
  time: { expr: "v.started_at", numeric: true },
  duration: { expr: "coalesce(v.ended_at - v.started_at, -1)", numeric: true },
  active: { expr: "coalesce(v.active_ms, -1)", numeric: true },
  foreground: { expr: "coalesce(v.foreground_ms, -1)", numeric: true },
  title: {
    expr: "(SELECT ti.text FROM pages p JOIN titles ti ON ti.id = p.title_id WHERE p.id = v.page_id)",
    numeric: false,
  },
  domain: {
    expr: "(SELECT d.name FROM hosts h JOIN domains d ON d.id = h.domain_id WHERE h.id = v.host_id)",
    numeric: false,
  },
};

export const GROUP_EXPR: Record<Exclude<GroupKey, "none" | "date">, string> = {
  domain: SORT_EXPR.domain.expr,
  device:
    "(SELECT dv.name FROM browser_profiles bp JOIN devices dv ON dv.id = bp.device_id WHERE bp.id = v.profile_id)",
  session: "coalesce(v.session_id, 0)",
};

export type OrderCol = { expr: string; dir: "asc" | "desc" };

/** Keyset predicate for an ORDER BY with mixed directions: a >= ? AND (a > ? OR (a = ? AND (b < ? OR ...))). */
export function keysetAfter(cols: OrderCol[], values: SqlParam[]): Where {
  const build = (i: number): Where => {
    const col = cols[i];
    if (!col) return { sql: "0", params: [] };
    const op = col.dir === "desc" ? "<" : ">";
    const value = values[i] ?? null;
    if (i === cols.length - 1) return { sql: `${col.expr} ${op} ?`, params: [value] };
    const rest = build(i + 1);
    return {
      sql: `(${col.expr} ${op} ? OR (${col.expr} = ? AND ${rest.sql}))`,
      params: [value, value, ...rest.params],
    };
  };
  const rest = build(0);
  const first = cols[0];
  if (!first || cols.length === 1) return rest;
  // Redundant, but unlike the OR it bounds the index range: deep pages seek instead of scanning from the top.
  return {
    sql: `${first.expr} ${first.dir === "desc" ? "<=" : ">="} ? AND ${rest.sql}`,
    params: [values[0] ?? null, ...rest.params],
  };
}
