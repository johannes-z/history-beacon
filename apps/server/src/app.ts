import { openapi } from "@elysiajs/openapi";
import { Elysia } from "elysia";
import { MAX_BATCH_BYTES } from "@hb/shared/telemetry";
import { authRoutes } from "./auth/routes.ts";
import type { Oidc } from "./auth/oidc.ts";
import type { AppContext } from "./context.ts";
import { adminRoutes, dataRoutes } from "./data/routes.ts";
import { isMigrated } from "./db/db.ts";
import { deviceRoutes } from "./devices/routes.ts";
import { SearchSyntaxError } from "./history/filters.ts";
import { historyRoutes } from "./history/routes.ts";
import { sessionGuard } from "./http.ts";
import { ingestRoutes } from "./ingest/routes.ts";
import { createLiveHub } from "./live/hub.ts";
import { webLiveRoutes } from "./live/web.ts";
import { settingsRoutes } from "./settings/routes.ts";
import { statsRoutes } from "./stats/routes.ts";
import { webRoutes } from "./web/static.ts";

// A batch of the HTTP size limit plus its message envelope; larger frames close the socket.
const MAX_LIVE_MESSAGE_BYTES = MAX_BATCH_BYTES + 4096;

const SECURITY_HEADERS = {
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "cross-origin-opener-policy": "same-origin",
} as const;

export function createApp(ctx: AppContext, oidc: Oidc | null) {
  const live = createLiveHub(ctx.now);
  // Bun's native router hands over params with locked properties; Elysia 1.4's schema defaults then throw on every `:id` route.
  return new Elysia({
    systemRouter: false,
    websocket: { maxPayloadLength: MAX_LIVE_MESSAGE_BYTES, idleTimeout: 120 },
  })
    .onRequest(({ set }) => {
      Object.assign(set.headers, SECURITY_HEADERS);
      if (ctx.config.publicUrl.protocol === "https:") {
        set.headers["strict-transport-security"] = "max-age=31536000";
      }
    })
    .onError(({ code, error, status, request }) => {
      if (code === "VALIDATION") return status(422, { code: "validation" });
      if (code === "NOT_FOUND") return status(404, { code: "not_found" });
      if (code === "PARSE") return status(400, { code: "bad_request" });
      if (error instanceof SearchSyntaxError)
        return status(400, { code: "search_syntax", errors: error.errors });
      if (error instanceof RangeError || error instanceof SyntaxError)
        return status(400, { code: "bad_request" });
      if (typeof code === "number") return;
      // The route without its query: queries carry search text, which stays out of logs.
      ctx.log.error("request failed", {
        route: `${request.method} ${new URL(request.url).pathname}`,
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(code),
      });
      if (error instanceof Error && ctx.config.nodeEnv === "development") {
        ctx.log.debug("stack", { stack: error.stack ?? null });
      }
      return status(500, { code: "internal" });
    })
    .get("/api/health", () => ({ status: "ok" }))
    .get("/api/ready", ({ status }) =>
      isMigrated(ctx.db) ? { status: "ready" } : status(503, { status: "migrations_pending" }),
    )
    .group("/api/v1", (api) =>
      api
        .use(ingestRoutes(ctx, live))
        .use(webLiveRoutes(ctx, live))
        .use(authRoutes(ctx, oidc))
        .use(historyRoutes(ctx))
        .use(statsRoutes(ctx))
        .use(deviceRoutes(ctx))
        .use(settingsRoutes(ctx))
        .use(dataRoutes(ctx))
        .use(adminRoutes(ctx)),
    )
    .use(new Elysia().use(sessionGuard(ctx)).use(openapi({ path: "/api/docs", provider: null })))
    .use(webRoutes(ctx));
}

export type App = ReturnType<typeof createApp>;
