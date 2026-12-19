import { Elysia, t, type Cookie } from "elysia";
import type { AppContext } from "../context.ts";
import { joinLimiter, originAllowed, sessionGuard, sessionLimits } from "../http.ts";
import { getUser, upsertUser } from "../users.ts";
import { OidcDeniedError, TX_MAX_AGE_S, type Oidc } from "./oidc.ts";
import {
  createSession,
  deleteSession,
  FRESH_LOGIN_MS,
  labelFromUserAgent,
  loadSession,
  OIDC_TX_COOKIE,
  SESSION_COOKIE,
  type AuthMethod,
} from "./sessions.ts";
import { userBySyncCode } from "./syncCode.ts";

// The fresh-login window, so the IdP asks for a password only when needed; never 0, which Authelia can't satisfy (authelia/authelia#13827).
const REAUTH_MAX_AGE_S = FRESH_LOGIN_MS / 1000;

/** Only same-origin relative paths: prevents open redirects. */
export function safeReturnTo(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\"))
    return "/";
  return value;
}

type Cookies = Record<string, Cookie<unknown>>;

export function authRoutes(ctx: AppContext, oidc: Oidc | null) {
  const joinLimit = joinLimiter(ctx);
  const limits = sessionLimits(ctx);

  /** Rotates the session on every login: the previous session (if any) is deleted. */
  const startSession = (
    cookie: Cookies,
    s: { userId: number; authMethod: AuthMethod; oidcAuthTime: number | null; label: string },
  ) => {
    const previous = cookie[SESSION_COOKIE]?.value;
    if (typeof previous === "string") {
      const old = loadSession(ctx.db, previous, limits, ctx.now());
      if (old) deleteSession(ctx.db, old.idHash);
    }
    const { token } = createSession(ctx.db, s, limits, ctx.now());
    cookie[SESSION_COOKIE]?.set({
      value: token,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: Math.floor(limits.absoluteMs / 1000),
    });
  };

  return new Elysia({ prefix: "/auth" })
    .get(
      "/login",
      async ({ query, cookie, headers, redirect }) => {
        const returnTo = safeReturnTo(query.returnTo);
        const now = ctx.now();
        if (ctx.config.devAuthUser) {
          const user = upsertUser(
            ctx.db,
            ctx.config.appSecret,
            {
              issuer: "dev",
              subject: ctx.config.devAuthUser,
              email: null,
              name: ctx.config.devAuthUser,
              isAdmin: true,
            },
            now,
          );
          startSession(cookie, {
            userId: user.id,
            authMethod: "dev",
            oidcAuthTime: now,
            label: labelFromUserAgent(headers["user-agent"]),
          });
          return redirect(returnTo);
        }
        if (!oidc) throw new Error("OIDC is not configured");
        const fresh = query.fresh === "1";
        const tx = await oidc.start(returnTo, fresh ? REAUTH_MAX_AGE_S : null, now);
        cookie[OIDC_TX_COOKIE]?.set({
          value: tx.cookie,
          httpOnly: true,
          secure: true,
          sameSite: "lax",
          path: "/",
          maxAge: TX_MAX_AGE_S,
        });
        return redirect(tx.url);
      },
      {
        query: t.Object({
          returnTo: t.Optional(t.String()),
          fresh: t.Optional(t.String()),
        }),
      },
    )
    .get("/callback", async ({ request, cookie, headers, redirect }) => {
      if (!oidc) return redirect("/");
      const txCookie = cookie[OIDC_TX_COOKIE]?.value;
      cookie[OIDC_TX_COOKIE]?.remove();
      const now = ctx.now();
      try {
        const { identity, returnTo } = await oidc.finish(
          new URL(request.url).search,
          typeof txCookie === "string" ? txCookie : undefined,
          now,
        );
        const user = upsertUser(ctx.db, ctx.config.appSecret, { ...identity }, now);
        if (user.disabled_at !== null) return redirect("/?auth_error=disabled");
        startSession(cookie, {
          userId: user.id,
          authMethod: "oidc",
          oidcAuthTime: identity.authTime,
          label: labelFromUserAgent(headers["user-agent"]),
        });
        ctx.log.info("login", { userId: user.id, method: "oidc" });
        return redirect(safeReturnTo(returnTo));
      } catch (err) {
        const code = err instanceof OidcDeniedError ? err.message : "failed";
        ctx.log.warn("oidc callback failed", {
          code,
          error: err instanceof Error ? err.name : "unknown",
        });
        return redirect(`/?auth_error=${encodeURIComponent(code)}`);
      }
    })
    .post(
      "/join",
      ({ body, cookie, headers, request, server, set, status }) => {
        if (!originAllowed(ctx, headers.origin)) return status(403, { code: "bad_origin" });
        const wait = joinLimit(request, server, ctx.now());
        if (wait) {
          set.headers["retry-after"] = String(wait);
          return status(429, { code: "rate_limited" });
        }
        const userId = userBySyncCode(ctx.db, body.syncCode);
        if (userId === null) return status(401, { code: "invalid_sync_code" });
        startSession(cookie, {
          userId,
          authMethod: "sync_code",
          oidcAuthTime: null,
          label: labelFromUserAgent(headers["user-agent"]),
        });
        ctx.log.info("login", { userId, method: "sync_code" });
        return { ok: true };
      },
      { body: t.Object({ syncCode: t.String({ maxLength: 64 }) }) },
    )
    .use(sessionGuard(ctx))
    .get("/me", ({ session, requireFreshLogin }) => {
      const user = getUser(ctx.db, session.userId);
      return {
        user: {
          id: session.userId,
          name: user?.name ?? null,
          email: user?.email ?? null,
          isAdmin: session.isAdmin,
        },
        csrfToken: session.csrfToken,
        authMethod: session.authMethod,
        freshLogin: requireFreshLogin(),
        oidcAvailable: oidc !== null || ctx.config.devAuthUser !== null,
      };
    })
    .post("/logout", async ({ session, cookie }) => {
      deleteSession(ctx.db, session.idHash);
      cookie[SESSION_COOKIE]?.remove();
      const logoutUrl =
        oidc && session.authMethod === "oidc"
          ? await oidc.logoutUrl(ctx.config.publicUrl.origin)
          : null;
      return { logoutUrl };
    });
}
