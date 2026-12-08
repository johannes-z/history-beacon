import type { Database } from "bun:sqlite";
import { createApp } from "../src/app.ts";
import { createOidc } from "../src/auth/oidc.ts";
import { loadConfig } from "../src/config.ts";
import { migrate, openDatabase } from "../src/db/db.ts";
import { createLiveHub } from "../src/live/hub.ts";
import { createLogger } from "../src/log.ts";
import type { AppContext } from "../src/context.ts";
import { upsertUser } from "../src/users.ts";
import { showSyncCode } from "../src/auth/syncCode.ts";
import { createSession, SESSION_COOKIE, type AuthMethod } from "../src/auth/sessions.ts";
import { uuidv7 } from "@hb/shared/ids";
import type { TelemetryEvent } from "@hb/shared/telemetry";

export const ORIGIN = "https://hist.test";
export const T0 = Date.UTC(2026, 5, 1, 8, 0);
export const DAY = 86_400_000;

export const BASE_ENV: Record<string, string> = {
  PUBLIC_URL: ORIGIN,
  APP_SECRET: "x".repeat(40),
  OIDC_ISSUER: "https://idp.test",
  OIDC_CLIENT_ID: "hist",
  DATABASE_PATH: ":memory:",
  LOG_LEVEL: "error",
  JOIN_RATE_PER_MINUTE: "1000",
};

/** The value of a cookie set by a response, or null when it isn't set. */
export function setCookie(res: Response, name: string): string | null {
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(";");
    if (pair?.startsWith(`${name}=`)) return pair.slice(name.length + 1);
  }
  return null;
}

export function setup(opts: { env?: Record<string, string>; oidc?: boolean; db?: Database } = {}) {
  const config = loadConfig({ ...BASE_ENV, ...opts.env });
  const db = opts.db ?? openDatabase(":memory:");
  const log = createLogger("error");
  migrate(db, { backupPath: null, log });
  let clock = T0 + 3_600_000;
  const now = () => clock;
  const ctx: AppContext = { db, config, log, now, live: createLiveHub(now) };
  const oidc =
    opts.oidc && config.oidc
      ? createOidc(config.oidc, config.appSecret, config.allowInsecureLocalhost)
      : null;
  const app = createApp(ctx, oidc);
  const request = (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    return app.handle(
      new Request(`http://localhost${path}`, {
        ...init,
        headers,
        body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      }),
    );
  };
  /** A browser holding a session cookie that sends Origin and the CSRF token like the web app. */
  const client = (token: string, csrfToken: string) => {
    const headers = {
      cookie: `${SESSION_COOKIE}=${token}`,
      origin: ORIGIN,
      "x-csrf-token": csrfToken,
    };
    return {
      token,
      csrfToken,
      get: (path: string) => request(path, { headers }),
      send: (method: string, path: string, json?: unknown) =>
        request(path, { method, headers, json }),
    };
  };
  return {
    ctx,
    db,
    app,
    request,
    client,
    now: () => clock,
    setClock: (ms: number) => {
      clock = ms;
    },
    user(subject = "alice", isAdmin = false) {
      const user = upsertUser(
        db,
        config.appSecret,
        { issuer: "https://idp.test", subject, email: null, name: subject, isAdmin },
        clock,
      );
      const syncCode = showSyncCode(db, config.appSecret, user.id) ?? "";
      return { user, syncCode };
    },
    session(userId: number, authMethod: AuthMethod = "oidc", oidcAuthTime: number | null = clock) {
      const s = createSession(
        db,
        { userId, authMethod, oidcAuthTime, label: "test" },
        { idleMs: 1e9, absoluteMs: 1e10 },
        clock,
      );
      return client(s.token, s.csrfToken);
    },
    /** Signs in with the sync code through `POST auth/join`, like a phone scanning the QR code. */
    async joinSession(syncCode: string, headers: Record<string, string> = {}) {
      const res = await request("/api/v1/auth/join", {
        method: "POST",
        headers: { origin: ORIGIN, ...headers },
        json: { syncCode },
      });
      const token = setCookie(res, SESSION_COOKIE);
      if (!token) return { res, session: null };
      const me = await request("/api/v1/auth/me", {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      });
      const { csrfToken } = (await me.json()) as { csrfToken: string };
      return { res, session: client(token, csrfToken) };
    },
    /** A request authenticated with an ingest key. */
    ingest(apiKey: string, path: string, init: RequestInit & { json?: unknown } = {}) {
      const headers = new Headers(init.headers);
      headers.set("authorization", `Bearer ${apiKey}`);
      return request(path, { ...init, headers });
    },
    async join(
      syncCode: string,
      opts: {
        installationId?: string;
        deviceId?: number;
        browser?: "chrome" | "edge" | "brave";
        detectedDeviceName?: string;
      } = {},
    ) {
      const installationId = opts.installationId ?? crypto.randomUUID();
      const res = await request("/api/v1/ingest/join", {
        method: "POST",
        json: {
          syncCode,
          installationId,
          deviceId: opts.deviceId,
          profile: {
            detectedDeviceName: opts.detectedDeviceName ?? "Chrome on Windows 11",
            detectedProfileName: "Default",
            browser: opts.browser ?? "chrome",
            browserVersion: "131",
            platform: "win",
          },
        },
      });
      const body = (await res.json()) as { apiKey?: string; code?: string };
      return { status: res.status, apiKey: body.apiKey ?? "", installationId, code: body.code };
    },
    async send(
      key: { apiKey: string; installationId: string },
      events: TelemetryEvent[],
      sentAt = clock,
    ) {
      const res = await request("/api/v1/ingest/events", {
        method: "POST",
        headers: { authorization: `Bearer ${key.apiKey}` },
        json: { installationId: key.installationId, sentAt, events },
      });
      const body = (await res.json()) as {
        results: { eventId: string; status: string; code?: string }[];
      };
      return {
        status: res.status,
        results: body.results,
        byId: (id: string) => body.results?.find((r) => r.eventId === id),
      };
    },
    count(table: string) {
      return db.query<{ c: number }, []>(`SELECT count(*) AS c FROM ${table}`).get()?.c ?? 0;
    },
  };
}

export type TestEnv = ReturnType<typeof setup>;
export type Client = ReturnType<TestEnv["client"]>;

export const ev = {
  sessionStart: (sessionId: string, at: number): TelemetryEvent => ({
    type: "session_start",
    eventId: uuidv7(),
    sessionId,
    at,
  }),
  sessionEnd: (sessionId: string, at: number): TelemetryEvent => ({
    type: "session_end",
    eventId: uuidv7(),
    sessionId,
    at,
    reason: "shutdown",
  }),
  visit: (
    visitId: string,
    at: number,
    url: string,
    extra: Partial<Extract<TelemetryEvent, { type: "visit_start" }>> = {},
  ): Extract<TelemetryEvent, { type: "visit_start" }> => ({
    type: "visit_start",
    eventId: uuidv7(),
    visitId,
    sessionId: "s1",
    tabId: 1,
    windowId: 1,
    url,
    title: `Title of ${url}`,
    at,
    transition: "link",
    qualifiers: [],
    source: "navigation",
    ...extra,
  }),
  /** A visit without session, tab or window, as imported or synced visits arrive. */
  detached: (
    visitId: string,
    at: number,
    url: string,
    source: "import" | "synced",
    title = `Title of ${url}`,
  ): Extract<TelemetryEvent, { type: "visit_start" }> => ({
    type: "visit_start",
    eventId: uuidv7(),
    visitId,
    url,
    title,
    at,
    transition: "link",
    qualifiers: [],
    source,
  }),
  title: (visitId: string, at: number, title: string): TelemetryEvent => ({
    type: "visit_title",
    eventId: uuidv7(),
    visitId,
    at,
    title,
  }),
  favicon: (visitId: string, at: number, favIconUrl: string): TelemetryEvent => ({
    type: "visit_favicon",
    eventId: uuidv7(),
    visitId,
    at,
    favIconUrl,
  }),
  end: (visitId: string, at: number): TelemetryEvent => ({
    type: "visit_end",
    eventId: uuidv7(),
    visitId,
    at,
    reason: "navigated",
  }),
  interval: (
    start: number,
    end: number,
    state: "active" | "idle" | "locked" | "unfocused",
    visitId?: string,
  ): TelemetryEvent => ({
    type: "interval",
    eventId: uuidv7(),
    start,
    end,
    state,
    ...(visitId ? { visitId } : {}),
  }),
  gap: (start: number, end: number, cause: "sleep" | "crash" = "sleep"): TelemetryEvent => ({
    type: "gap",
    eventId: uuidv7(),
    start,
    end,
    cause,
  }),
};
