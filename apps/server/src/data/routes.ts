import { RetentionPeriod } from "@hb/shared/retention";
import { Elysia, t } from "elysia";
import type { AppContext } from "../context.ts";
import { sessionGuard } from "../http.ts";
import { pruneOrphans } from "../ingest/pages.ts";
import { publishChanges } from "../live/publish.ts";
import { getPreferences } from "../users.ts";
import { systemMetrics } from "./metrics.ts";
import { purge } from "./purge.ts";
import { getRetention, previewRetention, setRetention } from "./retention.ts";

const EXPORT_TABLES = {
  visits: `SELECT v.id, v.client_id AS clientId, v.profile_id AS profileId, u.url, ti.text AS title, v.started_at AS startedAt,
             v.ended_at AS endedAt, v.end_reason AS endReason, v.transition, v.qualifiers, v.source,
             v.foreground_ms AS foregroundMs, v.active_ms AS activeMs
           FROM visits v JOIN urls u ON u.id = v.url_id JOIN pages p ON p.id = v.page_id JOIN titles ti ON ti.id = p.title_id
           WHERE v.user_id = ? AND v.id > ? ORDER BY v.id LIMIT 1000`,
  // Unary +: pages by id; the covering user index would read and sort all the user's intervals for every page.
  intervals: `SELECT ai.id, ai.profile_id AS profileId, ai.started_at AS startedAt, ai.ended_at AS endedAt, ai.state,
                (SELECT client_id FROM visits WHERE id = ai.visit_id) AS visitClientId
              FROM activity_intervals ai WHERE +ai.user_id = ? AND ai.id > ? ORDER BY ai.id LIMIT 1000`,
  gaps: `SELECT id, profile_id AS profileId, started_at AS startedAt, ended_at AS endedAt, cause FROM gaps
         WHERE user_id = ? AND id > ? ORDER BY id LIMIT 1000`,
} as const;

export function dataRoutes(ctx: AppContext) {
  return new Elysia()
    .use(sessionGuard(ctx))
    .get("/data/export", ({ session, requireFreshLogin, status }) => {
      if (!requireFreshLogin()) return status(403, { code: "fresh_login_required" });
      const userId = session.userId;
      const enc = new TextEncoder();
      const iso = (v: unknown) => (typeof v === "number" ? new Date(v).toISOString() : v);
      return new Response(
        new ReadableStream({
          start(controller) {
            const line = (o: unknown) => controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
            line({ type: "preferences", data: getPreferences(ctx.db, userId) });
            for (const [type, sql] of Object.entries(EXPORT_TABLES)) {
              const stmt = ctx.db.query<
                Record<string, unknown> & { id?: number },
                [number, number]
              >(sql);
              let after = 0;
              for (;;) {
                const rows = stmt.all(userId, after);
                for (const r of rows) {
                  line({
                    type,
                    data: { ...r, startedAt: iso(r.startedAt), endedAt: iso(r.endedAt) },
                  });
                }
                const last = rows.at(-1)?.id;
                if (rows.length < 1000 || last === undefined) break;
                after = last;
              }
            }
            controller.close();
          },
        }),
        {
          headers: {
            "content-type": "application/x-ndjson",
            "content-disposition": 'attachment; filename="history-export.ndjson"',
          },
        },
      );
    })
    .post(
      "/data/purge",
      ({ session, body, requireFreshLogin, status }) => {
        if (!requireFreshLogin()) return status(403, { code: "fresh_login_required" });
        const now = ctx.now();
        const end = now + 86_400_000;
        // An unbounded range would delete everything; "all" must be asked for explicitly.
        if (body.scope === "range" && body.from === undefined && body.to === undefined)
          return status(422, { code: "range_required" });
        const removed = purge(
          ctx.db,
          session.userId,
          body.scope === "all"
            ? { from: 0, to: end, domain: null }
            : {
                from: body.from ?? 0,
                to: body.to ?? end,
                domain: body.scope === "domain" ? body.domain : null,
              },
          now,
        );
        pruneOrphans(ctx.db);
        const deleted = removed.length;
        ctx.log.info("data purged", { userId: session.userId, scope: body.scope, deleted });
        publishChanges(ctx, session.userId, { kinds: ["visits", "activity"], removed });
        return { deleted };
      },
      {
        // Literal scopes: t.UnionEnum fills in its first value when the field is missing.
        body: t.Union([
          t.Object({ scope: t.Literal("all") }),
          t.Object({
            scope: t.Literal("range"),
            from: t.Optional(t.Integer()),
            to: t.Optional(t.Integer()),
          }),
          t.Object({
            scope: t.Literal("domain"),
            domain: t.String({ minLength: 1, maxLength: 253 }),
            from: t.Optional(t.Integer()),
            to: t.Optional(t.Integer()),
          }),
        ]),
      },
    )
    .get("/diagnostics/ingest", ({ session }) => ({
      profiles: ctx.db
        .query<
          {
            profileId: number;
            profileName: string;
            deviceName: string;
            lastSeenAt: number | null;
            batches: number;
            accepted: number | null;
            duplicate: number | null;
            rejected: number | null;
            deferred: number | null;
            lastBatchAt: number | null;
            lastOffsetMs: number | null;
            lastError: string | null;
          },
          [number]
        >(
          `SELECT bp.id AS profileId, bp.name AS profileName, d.name AS deviceName, bp.last_seen_at AS lastSeenAt,
             count(b.id) AS batches, sum(b.accepted) AS accepted, sum(b.duplicate) AS duplicate,
             sum(b.rejected) AS rejected, sum(b.deferred) AS deferred, max(b.received_at) AS lastBatchAt,
             (SELECT clock_offset_ms FROM ingest_batches WHERE profile_id = bp.id ORDER BY received_at DESC LIMIT 1) AS lastOffsetMs,
             (SELECT first_error FROM ingest_batches WHERE profile_id = bp.id AND first_error IS NOT NULL ORDER BY received_at DESC LIMIT 1) AS lastError
           FROM browser_profiles bp JOIN devices d ON d.id = bp.device_id
           LEFT JOIN ingest_batches b ON b.profile_id = bp.id
           WHERE bp.user_id = ? AND bp.installation_id IS NOT NULL GROUP BY bp.id ORDER BY d.name, bp.name`,
        )
        .all(session.userId),
    }));
}

export function adminRoutes(ctx: AppContext) {
  return new Elysia({ prefix: "/admin" })
    .use(sessionGuard(ctx))
    .onBeforeHandle(({ session, requireFreshLogin, status }) => {
      if (!session.isAdmin) return status(403, { code: "forbidden" });
      if (!requireFreshLogin()) return status(403, { code: "fresh_login_required" });
    })
    .get("/users", () => ({
      items: ctx.db
        .query<
          {
            id: number;
            issuer: string;
            subject: string;
            email: string | null;
            name: string | null;
            isAdmin: number;
            createdAt: number;
            disabledAt: number | null;
            devices: number;
          },
          []
        >(
          `SELECT id, issuer, subject, email, name, is_admin AS isAdmin, created_at AS createdAt, disabled_at AS disabledAt,
             (SELECT count(*) FROM devices WHERE user_id = users.id) AS devices FROM users ORDER BY id`,
        )
        .all(),
    }))
    .post(
      "/users/:id/disable",
      ({ params, session, status }) => {
        if (params.id === session.userId) return status(409, { code: "cannot_disable_self" });
        const now = ctx.now();
        // Disabling revokes the sync code, keys and sessions: unlike group removal, it stops sync-code sessions too.
        ctx.db.transaction(() => {
          ctx.db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(now, params.id);
          ctx.db
            .query("UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
            .run(now, params.id);
          ctx.db.query("DELETE FROM sessions WHERE user_id = ?").run(params.id);
          ctx.db.query("DELETE FROM sync_codes WHERE user_id = ?").run(params.id);
        })();
        return { ok: true };
      },
      { params: t.Object({ id: t.Numeric() }) },
    )
    .post(
      "/users/:id/enable",
      ({ params }) => {
        ctx.db.query("UPDATE users SET disabled_at = NULL WHERE id = ?").run(params.id);
        return { ok: true };
      },
      { params: t.Object({ id: t.Numeric() }) },
    )
    .delete(
      "/users/:id",
      ({ params, session, status }) => {
        if (params.id === session.userId) return status(409, { code: "cannot_delete_self" });
        const r = ctx.db.query("DELETE FROM users WHERE id = ?").run(params.id);
        pruneOrphans(ctx.db);
        return r.changes ? { ok: true } : status(404, { code: "not_found" });
      },
      { params: t.Object({ id: t.Numeric() }) },
    )
    .get("/metrics", () => systemMetrics(ctx.db))
    .get("/retention", () => getRetention(ctx.db))
    .put(
      "/retention",
      ({ body, session }) => {
        const deleted = setRetention(ctx, body.days, session.userId);
        return { ...getRetention(ctx.db), deleted };
      },
      { body: t.Object({ days: t.Union([RetentionPeriod, t.Null()]) }) },
    )
    .post("/retention/preview", ({ body }) => previewRetention(ctx.db, body.days, ctx.now()), {
      body: t.Object({ days: RetentionPeriod }),
    });
}
