import { Elysia, t } from "elysia";
import { Preferences } from "@hb/shared/preferences";
import { ExclusionRule, QueryParamRule, sanitizeUrl, type PrivacyRules } from "@hb/shared/url";
import type { AppContext } from "../context.ts";
import { sessionGuard } from "../http.ts";
import { pruneOrphans } from "../ingest/pages.ts";
import { publishChanges } from "../live/publish.ts";
import { getPreferences } from "../users.ts";
import { recategorize } from "./categories.ts";

const Id = t.Object({ id: t.Numeric() });

function privacyRules(ctx: AppContext, userId: number): PrivacyRules {
  const prefs = getPreferences(ctx.db, userId);
  return {
    exclusions: ctx.db
      .query<ExclusionRule, [number]>(
        "SELECT kind, value FROM exclusion_rules WHERE user_id = ? AND profile_id IS NULL",
      )
      .all(userId),
    allowedParams: ctx.db
      .query<QueryParamRule, [number]>(
        "SELECT domain, param FROM query_param_rules WHERE user_id = ?",
      )
      .all(userId),
    keepFragment: prefs.keepFragment,
    excludeLocalNetwork: prefs.excludeLocalNetwork,
  };
}

/** Deletes visits matched by an exclusion rule, for "delete existing matching history"; returns their ids. */
function deleteMatching(
  ctx: AppContext,
  userId: number,
  rule: ExclusionRule,
  now: number,
): number[] {
  const value = rule.value.trim().toLowerCase();
  const like = (s: string) => s.replace(/[\\%_]/g, "\\$&");
  const where =
    rule.kind === "host"
      ? { sql: "v.host_id IN (SELECT id FROM hosts WHERE hostname = ?)", params: [value] }
      : rule.kind === "suffix"
        ? {
            sql: "v.host_id IN (SELECT id FROM hosts WHERE hostname = ? OR hostname LIKE ? ESCAPE '\\')",
            params: [value.replace(/^\*?\./, ""), `%.${like(value.replace(/^\*?\./, ""))}`],
          }
        : {
            sql: "v.url_id IN (SELECT id FROM urls WHERE url LIKE ? ESCAPE '\\')",
            params: [like(rule.value.trim()).replaceAll("*", "%")],
          };
  return ctx.db.transaction(() => {
    ctx.db
      .query(
        `INSERT OR IGNORE INTO tombstones (profile_id, client_id, deleted_at)
         SELECT v.profile_id, v.client_id, ? FROM visits v WHERE v.user_id = ? AND ${where.sql}`,
      )
      .run(now, userId, ...where.params);
    return ctx.db
      .query<{ id: number }, (string | number)[]>(
        `DELETE FROM visits WHERE id IN (SELECT v.id FROM visits v WHERE v.user_id = ? AND ${where.sql}) RETURNING id`,
      )
      .all(userId, ...where.params)
      .map((r) => r.id);
  })();
}

export function settingsRoutes(ctx: AppContext) {
  return new Elysia()
    .use(sessionGuard(ctx))
    .get("/preferences", ({ session }) => getPreferences(ctx.db, session.userId))
    .put(
      "/preferences",
      ({ session, body }) => {
        ctx.db
          .query("UPDATE preferences SET json = ? WHERE user_id = ?")
          .run(JSON.stringify(body), session.userId);
        return body;
      },
      { body: Preferences },
    )
    .get("/exclusions", ({ session }) => ({
      items: ctx.db
        .query<
          {
            id: number;
            profileId: number | null;
            kind: ExclusionRule["kind"];
            value: string;
            createdAt: number;
          },
          [number]
        >(
          "SELECT id, profile_id AS profileId, kind, value, created_at AS createdAt FROM exclusion_rules WHERE user_id = ? ORDER BY id",
        )
        .all(session.userId),
    }))
    .post(
      "/exclusions",
      ({ session, body, status }) => {
        if (body.profileId !== undefined) {
          const owned = ctx.db
            .query("SELECT 1 FROM browser_profiles WHERE id = ? AND user_id = ?")
            .get(body.profileId, session.userId);
          if (!owned) return status(404, { code: "unknown_profile" });
        }
        const now = ctx.now();
        const r = ctx.db
          .query(
            "INSERT OR IGNORE INTO exclusion_rules (user_id, profile_id, kind, value, created_at) VALUES (?, ?, ?, ?, ?)",
          )
          .run(session.userId, body.profileId ?? null, body.kind, body.value.trim(), now);
        const removed = body.deleteExisting ? deleteMatching(ctx, session.userId, body, now) : [];
        if (removed.length) {
          pruneOrphans(ctx.db);
          publishChanges(ctx, session.userId, { kinds: ["visits"], removed });
        }
        return { created: r.changes > 0, deleted: removed.length };
      },
      {
        body: t.Composite([
          ExclusionRule,
          t.Object({ profileId: t.Optional(t.Integer()), deleteExisting: t.Optional(t.Boolean()) }),
        ]),
      },
    )
    .delete(
      "/exclusions/:id",
      ({ session, params, status }) =>
        ctx.db
          .query("DELETE FROM exclusion_rules WHERE id = ? AND user_id = ?")
          .run(params.id, session.userId).changes
          ? { ok: true }
          : status(404, { code: "not_found" }),
      { params: Id },
    )
    .post(
      "/exclusions/preview",
      ({ session, body }) =>
        sanitizeUrl(body.url, privacyRules(ctx, session.userId), ctx.config.publicUrl.origin),
      { body: t.Object({ url: t.String({ maxLength: 4096 }) }) },
    )
    .get("/query-params", ({ session }) => ({
      items: ctx.db
        .query<{ id: number; domain: string | null; param: string }, [number]>(
          "SELECT id, domain, param FROM query_param_rules WHERE user_id = ? ORDER BY coalesce(domain, ''), param",
        )
        .all(session.userId),
    }))
    .post(
      "/query-params",
      ({ session, body }) => ({
        created:
          ctx.db
            .query(
              "INSERT OR IGNORE INTO query_param_rules (user_id, domain, param) VALUES (?, ?, ?)",
            )
            .run(session.userId, body.domain?.toLowerCase() ?? null, body.param).changes > 0,
      }),
      { body: QueryParamRule },
    )
    .delete(
      "/query-params/:id",
      ({ session, params, status }) =>
        ctx.db
          .query("DELETE FROM query_param_rules WHERE id = ? AND user_id = ?")
          .run(params.id, session.userId).changes
          ? { ok: true }
          : status(404, { code: "not_found" }),
      { params: Id },
    )
    .get("/categories", ({ session }) => ({
      categories: ctx.db
        .query<{ id: number; name: string; color: string; domains: number }, [number]>(
          `SELECT c.id, c.name, c.color, (SELECT count(*) FROM domain_categories dc WHERE dc.category_id = c.id) AS domains
           FROM categories c WHERE c.user_id = ? ORDER BY c.name`,
        )
        .all(session.userId),
      rules: ctx.db
        .query<
          { id: number; categoryId: number; kind: string; value: string; priority: number },
          [number]
        >(
          "SELECT id, category_id AS categoryId, kind, value, priority FROM category_rules WHERE user_id = ? ORDER BY priority DESC, id",
        )
        .all(session.userId),
    }))
    .post(
      "/categories",
      ({ session, body, status }) => {
        const r = ctx.db
          .query("INSERT OR IGNORE INTO categories (user_id, name, color) VALUES (?, ?, ?)")
          .run(session.userId, body.name.trim(), body.color);
        return r.changes ? { id: Number(r.lastInsertRowid) } : status(409, { code: "name_taken" });
      },
      {
        body: t.Object({
          name: t.String({ minLength: 1, maxLength: 60 }),
          color: t.String({ pattern: "^#[0-9a-fA-F]{6}$" }),
        }),
      },
    )
    .put(
      "/categories/:id",
      ({ session, params, body, status }) =>
        ctx.db
          .query("UPDATE categories SET name = ?, color = ? WHERE id = ? AND user_id = ?")
          .run(body.name.trim(), body.color, params.id, session.userId).changes
          ? { ok: true }
          : status(404, { code: "not_found" }),
      {
        params: Id,
        body: t.Object({
          name: t.String({ minLength: 1, maxLength: 60 }),
          color: t.String({ pattern: "^#[0-9a-fA-F]{6}$" }),
        }),
      },
    )
    .delete(
      "/categories/:id",
      ({ session, params, status }) =>
        ctx.db
          .query("DELETE FROM categories WHERE id = ? AND user_id = ?")
          .run(params.id, session.userId).changes
          ? { ok: true }
          : status(404, { code: "not_found" }),
      { params: Id },
    )
    .post(
      "/category-rules",
      ({ session, body, status }) => {
        const owned = ctx.db
          .query("SELECT 1 FROM categories WHERE id = ? AND user_id = ?")
          .get(body.categoryId, session.userId);
        if (!owned) return status(404, { code: "unknown_category" });
        ctx.db
          .query(
            "INSERT INTO category_rules (user_id, category_id, kind, value, priority) VALUES (?, ?, ?, ?, ?)",
          )
          .run(
            session.userId,
            body.categoryId,
            body.kind,
            body.value.trim().toLowerCase(),
            body.priority ?? 0,
          );
        recategorize(ctx.db, session.userId);
        return { ok: true };
      },
      {
        body: t.Object({
          categoryId: t.Integer(),
          // Literals, not t.UnionEnum: that fills in "domain" when the field is missing.
          kind: t.Union([t.Literal("domain"), t.Literal("suffix"), t.Literal("pattern")]),
          value: t.String({ minLength: 1, maxLength: 253 }),
          priority: t.Optional(t.Integer({ minimum: -1000, maximum: 1000 })),
        }),
      },
    )
    .delete(
      "/category-rules/:id",
      ({ session, params, status }) => {
        const changes = ctx.db
          .query("DELETE FROM category_rules WHERE id = ? AND user_id = ?")
          .run(params.id, session.userId).changes;
        if (!changes) return status(404, { code: "not_found" });
        recategorize(ctx.db, session.userId);
        return { ok: true };
      },
      { params: Id },
    )
    .put(
      "/domains/:name/category",
      ({ session, params, body, status }) => {
        const domain = ctx.db
          .query<{ id: number }, [string]>("SELECT id FROM domains WHERE name = ?")
          .get(params.name);
        if (!domain) return status(404, { code: "unknown_domain" });
        if (body.categoryId === null) {
          ctx.db
            .query("DELETE FROM domain_categories WHERE user_id = ? AND domain_id = ?")
            .run(session.userId, domain.id);
          recategorize(ctx.db, session.userId);
          return { ok: true };
        }
        const owned = ctx.db
          .query("SELECT 1 FROM categories WHERE id = ? AND user_id = ?")
          .get(body.categoryId, session.userId);
        if (!owned) return status(404, { code: "unknown_category" });
        ctx.db
          .query(
            `INSERT INTO domain_categories (user_id, domain_id, category_id, source) VALUES (?, ?, ?, 'manual')
             ON CONFLICT (user_id, domain_id) DO UPDATE SET category_id = excluded.category_id, source = 'manual'`,
          )
          .run(session.userId, domain.id, body.categoryId);
        return { ok: true };
      },
      {
        params: t.Object({ name: t.String({ maxLength: 253 }) }),
        body: t.Object({ categoryId: t.Union([t.Integer(), t.Null()]) }),
      },
    );
}
