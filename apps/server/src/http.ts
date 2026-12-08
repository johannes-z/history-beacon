import { Elysia } from "elysia";
import { authenticateKey } from "./auth/apiKeys.ts";
import { csrfMatches, hasFreshLogin, loadSession, SESSION_COOKIE } from "./auth/sessions.ts";
import type { AppContext } from "./context.ts";
import { clientIp, createRateLimiter, type RateLimiter } from "./rateLimit.ts";

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function sessionLimits(ctx: AppContext) {
  return { idleMs: ctx.config.sessionIdleMs, absoluteMs: ctx.config.sessionAbsoluteMs };
}

/** Same-origin check for unsafe methods; PUBLIC_URL is authoritative (no Host/X-Forwarded trust). */
export function originAllowed(ctx: AppContext, origin: string | undefined) {
  return origin === ctx.config.publicUrl.origin;
}

/** Session cookie + Origin + X-CSRF-Token on unsafe methods. Every query below is scoped by session.userId. */
export function sessionGuard(ctx: AppContext) {
  return new Elysia({ name: "session-guard" }).resolve(
    { as: "scoped" },
    ({ cookie, headers, request, status }) => {
      const token = cookie[SESSION_COOKIE]?.value;
      const session = loadSession(
        ctx.db,
        typeof token === "string" ? token : undefined,
        sessionLimits(ctx),
        ctx.now(),
      );
      if (!session) return status(401, { code: "unauthenticated" });
      if (UNSAFE.has(request.method)) {
        if (!originAllowed(ctx, headers.origin)) return status(403, { code: "bad_origin" });
        if (!csrfMatches(session, headers["x-csrf-token"]))
          return status(403, { code: "bad_csrf" });
      }
      return {
        session,
        /** OIDC-only actions: showing/resetting the sync code, removing devices, purge, full export, admin. */
        requireFreshLogin: () => hasFreshLogin(session, ctx.now()),
      };
    },
  );
}

/** One bucket per key, shared by HTTP requests and live-socket batches. */
export function ingestLimiter(ctx: AppContext): RateLimiter {
  return createRateLimiter(
    ctx.config.ingestRatePerMinute,
    Math.max(10, ctx.config.ingestRatePerMinute / 4),
  );
}

export function ingestGuard(ctx: AppContext, limiter: RateLimiter) {
  return new Elysia({ name: "ingest-guard" }).resolve(
    { as: "scoped" },
    ({ headers, set, status }) => {
      const now = ctx.now();
      const principal = authenticateKey(ctx.db, headers.authorization, now);
      if (!principal) return status(401, { code: "invalid_key" });
      const wait = limiter.take(`key:${principal.keyId}`, now);
      if (wait > 0) {
        set.headers["retry-after"] = String(wait);
        return status(429, { code: "rate_limited" });
      }
      return { principal };
    },
  );
}

export function joinLimiter(ctx: AppContext) {
  const limiter = createRateLimiter(ctx.config.joinRatePerMinute, ctx.config.joinRatePerMinute);
  return (
    request: Request,
    server: { requestIP(r: Request): { address: string } | null } | null,
    now: number,
  ) => {
    const ip = clientIp(
      server?.requestIP(request)?.address ?? null,
      request.headers.get("x-forwarded-for"),
      ctx.config.trustedProxies,
    );
    return limiter.take(`join:${ip}`, now);
  };
}
