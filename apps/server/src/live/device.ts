import { TypeCompiler } from "@sinclair/typebox/compiler";
import { Elysia } from "elysia";
import { DeviceClientMessage, LIVE_CLOSE, type DeviceServerMessage } from "@hb/shared/live";
import { authenticateKey, keyActive, type IngestPrincipal } from "../auth/apiKeys.ts";
import type { AppContext } from "../context.ts";
import { ingestEvents, touchProfile } from "../ingest/events.ts";
import type { RateLimiter } from "../rateLimit.ts";
import type { LiveHub } from "./hub.ts";

const checkMessage = TypeCompiler.Compile(DeviceClientMessage);
const DEVICE_AUTH_TIMEOUT_MS = 10_000;

type Connection = {
  principal: IngestPrincipal | null;
  authTimer: ReturnType<typeof setTimeout>;
  release: () => void;
};

/** The extension's live channel: same key, validation, rate limit and ingest path as `POST ingest/events`. */
export function deviceLiveRoutes(ctx: AppContext, live: LiveHub, limiter: RateLimiter) {
  const connections = new Map<string, Connection>();

  return new Elysia().ws("/live", {
    open(ws) {
      const authTimer = setTimeout(
        () => ws.close(LIVE_CLOSE.authTimeout, "auth_timeout"),
        DEVICE_AUTH_TIMEOUT_MS,
      );
      connections.set(ws.id, { principal: null, authTimer, release: () => undefined });
    },
    message(ws, raw) {
      const conn = connections.get(ws.id);
      if (!conn) return;
      // Elysia sends whatever a handler returns, so replies must return nothing.
      const reply = (msg: DeviceServerMessage) => {
        ws.send(JSON.stringify(msg));
      };
      if (!checkMessage.Check(raw)) return ws.close(LIVE_CLOSE.badMessage, "bad_message");
      const msg = raw;
      const now = ctx.now();

      if (msg.type === "auth") {
        if (conn.principal) return ws.close(LIVE_CLOSE.badMessage, "already_authenticated");
        const principal = authenticateKey(ctx.db, `Bearer ${msg.apiKey}`, now);
        if (!principal) return ws.close(LIVE_CLOSE.unauthorized, "invalid_key");
        if (principal.installationId !== msg.installationId)
          return ws.close(LIVE_CLOSE.installationMismatch, "installation_mismatch");
        clearTimeout(conn.authTimer);
        conn.principal = principal;
        conn.release = live.add({
          userId: principal.userId,
          listens: false,
          isValid: (at) => keyActive(ctx.db, principal.keyId, at),
          send: () => undefined,
          close: (code, reason) => ws.close(code, reason),
        });
        touchProfile(ctx, principal, now);
        return reply({ type: "ready", serverTime: now });
      }

      const { principal } = conn;
      // Revocation is checked on every message, like every HTTP request.
      if (!principal || !keyActive(ctx.db, principal.keyId, now))
        return ws.close(LIVE_CLOSE.unauthorized, "invalid_key");

      if (msg.type === "ping") {
        touchProfile(ctx, principal, now);
        return reply({ type: "pong" });
      }

      const wait = limiter.take(`key:${principal.keyId}`, now);
      if (wait > 0) return ws.close(LIVE_CLOSE.rateLimited, String(wait));
      try {
        const outcome = ingestEvents(ctx, live, principal, msg.batch);
        if (!outcome.ok) return ws.close(LIVE_CLOSE.installationMismatch, outcome.code);
        return reply({ type: "results", results: outcome.results, serverTime: outcome.serverTime });
      } catch (err) {
        // Nothing was acknowledged, so the client keeps the events and retries.
        ctx.log.error("live ingest failed", {
          error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        });
        return ws.close(1011, "internal");
      }
    },
    close(ws) {
      const conn = connections.get(ws.id);
      if (!conn) return;
      clearTimeout(conn.authTimer);
      conn.release();
      connections.delete(ws.id);
    },
  });
}
