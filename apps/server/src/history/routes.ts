import { Elysia, t } from "elysia";
import type { AppContext } from "../context.ts";
import { sessionGuard } from "../http.ts";
import { pruneOrphans } from "../ingest/pages.ts";
import { visitWhere, type SqlParam } from "./filters.ts";
import {
  decodeCursor,
  deleteVisits,
  listVisits,
  toVisitRow,
  VISIT_COLUMNS,
  VISIT_JOINS,
} from "./query.ts";
import { openTabs } from "./tabs.ts";

export const FilterQuery = {
  q: t.Optional(t.String({ maxLength: 2000 })),
  from: t.Optional(t.Numeric()),
  to: t.Optional(t.Numeric()),
  tz: t.Optional(t.String({ maxLength: 64 })),
};

function validTimeZone(tz: string | undefined): string {
  if (!tz) return "UTC";
  // Throws RangeError for unknown zones; mapped to 400 by the error handler.
  return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
}

export function filterOf(
  userId: number,
  q: { q?: string; from?: number; to?: number; tz?: string },
) {
  return {
    userId,
    q: q.q ?? "",
    from: q.from ?? null,
    to: q.to ?? null,
    timeZone: validTimeZone(q.tz),
  };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Leading =,+,-,@ would be evaluated as formulas by spreadsheet apps.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

const EXPORT_FIELDS = [
  "startedAt",
  "endedAt",
  "durationMs",
  "foregroundMs",
  "activeMs",
  "url",
  "title",
  "host",
  "domain",
  "deviceName",
  "profileName",
  "browser",
  "transition",
  "source",
] as const;

export function historyRoutes(ctx: AppContext) {
  return new Elysia()
    .use(sessionGuard(ctx))
    .get(
      "/visits",
      ({ session, query }) =>
        listVisits(ctx.db, {
          filter: filterOf(session.userId, query),
          sort: query.sort ?? "time",
          dir: query.dir ?? "desc",
          group: query.group ?? "none",
          limit: query.limit ?? 100,
          cursor: decodeCursor(query.cursor),
        }),
      {
        query: t.Object({
          ...FilterQuery,
          // Elysia fills a missing optional enum with a value: the default must be explicit.
          sort: t.Optional(
            t.UnionEnum(["time", "duration", "active", "foreground", "title", "domain"], {
              default: "time",
            }),
          ),
          dir: t.Optional(t.UnionEnum(["desc", "asc"], { default: "desc" })),
          group: t.Optional(
            t.UnionEnum(["none", "date", "domain", "device", "session"], { default: "none" }),
          ),
          limit: t.Optional(t.Numeric({ minimum: 1, maximum: 500 })),
          cursor: t.Optional(t.String({ maxLength: 2000 })),
        }),
      },
    )
    .get(
      "/visits/:id",
      ({ session, params, status }) => {
        const row = ctx.db
          .query<
            Parameters<typeof toVisitRow>[0] & { openerVisitId: number | null },
            [number, number]
          >(
            `SELECT ${VISIT_COLUMNS}, v.opener_visit_id AS openerVisitId FROM visits v ${VISIT_JOINS} WHERE v.id = ? AND v.user_id = ?`,
          )
          .get(params.id, session.userId);
        if (!row) return status(404, { code: "not_found" });
        const titles = ctx.db
          .query<{ title: string; observedAt: number }, [number]>(
            "SELECT t.text AS title, s.observed_at AS observedAt FROM title_snapshots s JOIN titles t ON t.id = s.title_id WHERE s.visit_id = ? ORDER BY s.observed_at",
          )
          .all(row.id);
        const intervals = ctx.db
          .query<{ start: number; end: number; state: string }, [number]>(
            "SELECT started_at AS start, ended_at AS end, state FROM activity_intervals WHERE visit_id = ? ORDER BY started_at",
          )
          .all(row.id);
        const { openerVisitId, ...visit } = row;
        return { visit: toVisitRow(visit), openerVisitId, titles, intervals };
      },
      { params: t.Object({ id: t.Numeric() }) },
    )
    .delete(
      "/visits",
      ({ session, body, query }) => {
        const deleted = deleteVisits(
          ctx.db,
          session.userId,
          body.ids
            ? { ids: body.ids }
            : { filter: filterOf(session.userId, { ...body, tz: query.tz }) },
          ctx.now(),
        );
        pruneOrphans(ctx.db);
        return { deleted };
      },
      {
        query: t.Object({ tz: t.Optional(t.String({ maxLength: 64 })) }),
        body: t.Object({
          ids: t.Optional(t.Array(t.Integer(), { maxItems: 5000 })),
          q: t.Optional(t.String({ maxLength: 2000 })),
          from: t.Optional(t.Integer()),
          to: t.Optional(t.Integer()),
        }),
      },
    )
    .get(
      "/visits/export",
      ({ session, query }) => {
        const filter = filterOf(session.userId, query);
        const where = visitWhere(filter);
        const format = query.format ?? "json";
        const headers = {
          "content-type": format === "csv" ? "text/csv; charset=utf-8" : "application/json",
          "content-disposition": `attachment; filename="history.${format}"`,
        };
        const stmt = ctx.db.query<Parameters<typeof toVisitRow>[0], SqlParam[]>(
          `SELECT ${VISIT_COLUMNS} FROM visits v ${VISIT_JOINS}
           WHERE ${where.sql} AND (v.started_at, v.id) < (?, ?) ORDER BY v.started_at DESC, v.id DESC LIMIT 1000`,
        );
        const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
        return new Response(
          new ReadableStream({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(
                enc.encode(format === "csv" ? `${EXPORT_FIELDS.join(",")}\n` : "["),
              );
              let cursor: [number, number] = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
              let first = true;
              for (;;) {
                const rows = stmt.all(...where.params, ...cursor).map((r) => toVisitRow(r));
                for (const r of rows) {
                  const record = { ...r, startedAt: iso(r.startedAt), endedAt: iso(r.endedAt) };
                  if (format === "csv") {
                    controller.enqueue(
                      enc.encode(`${EXPORT_FIELDS.map((f) => csvCell(record[f])).join(",")}\n`),
                    );
                  } else {
                    const { groupKey: _g, faviconUrl: _f, ...out } = record;
                    controller.enqueue(enc.encode(`${first ? "" : ","}\n${JSON.stringify(out)}`));
                    first = false;
                  }
                }
                const last = rows.at(-1);
                if (!last || rows.length < 1000) break;
                cursor = [last.startedAt, last.id];
              }
              if (format === "json") controller.enqueue(enc.encode("\n]\n"));
              controller.close();
            },
          }),
          { headers },
        );
      },
      {
        query: t.Object({
          ...FilterQuery,
          format: t.Optional(t.UnionEnum(["json", "csv"], { default: "json" })),
        }),
      },
    )
    .get("/tabs/open", ({ session }) => openTabs(ctx.db, session.userId, ctx.now()));
}
