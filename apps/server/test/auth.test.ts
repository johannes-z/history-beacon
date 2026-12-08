import { describe, expect, test } from "bun:test";
import { DEFAULT_PREFERENCES } from "@hb/shared/preferences";
import { issueKey } from "../src/auth/apiKeys.ts";
import { FRESH_LOGIN_MS, labelFromUserAgent, SESSION_COOKIE } from "../src/auth/sessions.ts";
import {
  generateSyncCode,
  normalizeSyncCode,
  setSyncCode,
  showSyncCode,
  userBySyncCode,
} from "../src/auth/syncCode.ts";
import { ev, ORIGIN, setCookie, setup, T0, type TestEnv } from "./helpers.ts";

const HOUR = 3_600_000;
const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){4}$/;

const hello = (env: TestEnv, apiKey: string) => env.ingest(apiKey, "/api/v1/ingest/hello");

describe("web sessions", () => {
  test("sync-code sessions get a __Host- cookie with HttpOnly, Secure, SameSite=Lax and Path=/", async () => {
    const env = setup({ env: { SESSION_ABSOLUTE_DAYS: "2" } });
    const { res } = await env.joinSession(env.user().syncCode);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? "";
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; Secure/i);
    expect(cookie).toMatch(/; SameSite=Lax/i);
    expect(cookie).toMatch(/; Path=\/(;|$)/);
    expect(cookie).not.toMatch(/Domain=/i);
    expect(cookie).toMatch(/Max-Age=172800/i);
    // The token is random and stored only as a hash.
    const token = setCookie(res, SESSION_COOKIE) ?? "";
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(env.db.query("SELECT id_hash FROM sessions WHERE id_hash = ?").get(token)).toBeNull();
  });

  test("idle expiry: activity keeps the session alive, inactivity ends it", async () => {
    const env = setup({ env: { SESSION_IDLE_HOURS: "1" } });
    const { session } = await env.joinSession(env.user().syncCode);
    if (!session) throw new Error("no session");
    for (let i = 0; i < 3; i++) {
      env.setClock(env.now() + 50 * 60_000);
      expect((await session.get("/api/v1/auth/me")).status).toBe(200);
    }
    env.setClock(env.now() + HOUR);
    expect((await session.get("/api/v1/auth/me")).status).toBe(401);
    expect(env.count("sessions")).toBe(0);
  });

  test("absolute expiry ends an active session", async () => {
    const env = setup({ env: { SESSION_IDLE_HOURS: "1", SESSION_ABSOLUTE_DAYS: "1" } });
    const { session } = await env.joinSession(env.user().syncCode);
    if (!session) throw new Error("no session");
    let last = 200;
    for (let t = 0; t < 24 * 60 && last === 200; t += 50) {
      env.setClock(env.now() + 50 * 60_000);
      last = (await session.get("/api/v1/auth/me")).status;
      if (env.now() - (T0 + HOUR) < 24 * HOUR) expect(last).toBe(200);
    }
    expect(last).toBe(401);
  });

  test("scanning the code again rotates the session and the old cookie stops working", async () => {
    const env = setup();
    const { syncCode } = env.user();
    const first = await env.joinSession(syncCode);
    const second = await env.request("/api/v1/auth/join", {
      method: "POST",
      headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${first.session?.token}` },
      json: { syncCode },
    });
    expect(second.status).toBe(200);
    expect((await first.session?.get("/api/v1/auth/me"))?.status).toBe(401);
    expect(env.count("sessions")).toBe(1);
  });

  test("unknown, missing and garbage cookies are unauthenticated", async () => {
    const env = setup();
    expect((await env.request("/api/v1/auth/me")).status).toBe(401);
    const res = await env.request("/api/v1/auth/me", {
      headers: { cookie: `${SESSION_COOKIE}=nope` },
    });
    expect([res.status, await res.json()]).toEqual([401, { code: "unauthenticated" }]);
  });

  test("CSRF: every unsafe method needs the session's token and a same-origin Origin", async () => {
    const env = setup();
    const { user } = env.user();
    const s = env.session(user.id);
    const other = env.session(user.id);
    const bodies: Record<string, unknown> = {
      "POST /api/v1/categories": { name: "News", color: "#112233" },
      "PUT /api/v1/preferences": DEFAULT_PREFERENCES,
      "DELETE /api/v1/visits": { ids: [] },
    };
    const call = (route: string, headers: Record<string, string>) => {
      const [method, path] = route.split(" ");
      return env.request(path ?? "", {
        method,
        headers: { cookie: `${SESSION_COOKIE}=${s.token}`, ...headers },
        json: bodies[route],
      });
    };
    for (const route of Object.keys(bodies)) {
      expect((await call(route, { "x-csrf-token": s.csrfToken })).status).toBe(403);
      const wrong = await call(route, { origin: ORIGIN, "x-csrf-token": other.csrfToken });
      expect([wrong.status, await wrong.json()]).toEqual([403, { code: "bad_csrf" }]);
      const evil = await call(route, { origin: "http://hist.test", "x-csrf-token": s.csrfToken });
      expect([evil.status, await evil.json()]).toEqual([403, { code: "bad_origin" }]);
    }
    expect(env.count("categories")).toBe(0);
    // Safe methods need neither.
    expect(
      (
        await env.request("/api/v1/preferences", {
          headers: { cookie: `${SESSION_COOKIE}=${s.token}` },
        })
      ).status,
    ).toBe(200);
  });

  test("a disabled user's session stops working immediately", async () => {
    const env = setup();
    const { user } = env.user();
    const s = env.session(user.id);
    env.db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(env.now(), user.id);
    expect((await s.get("/api/v1/auth/me")).status).toBe(401);
  });

  test("freshness: OIDC logins count for 15 minutes, sync-code sessions never", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const oidc = env.session(user.id, "oidc", env.now());
    const meOf = async (s: { get: (p: string) => Promise<Response> }) =>
      ((await (await s.get("/api/v1/auth/me")).json()) as { freshLogin: boolean }).freshLogin;
    expect(await meOf(oidc)).toBe(true);
    env.setClock(env.now() + FRESH_LOGIN_MS - 1);
    expect(await meOf(oidc)).toBe(true);
    env.setClock(env.now() + 1);
    expect(await meOf(oidc)).toBe(false);
    const { session } = await env.joinSession(syncCode);
    if (!session) throw new Error("no session");
    expect(await meOf(session)).toBe(false);
  });

  test("labels come from the user agent", () => {
    expect(labelFromUserAgent(undefined)).toBe("Unknown browser");
    expect(
      labelFromUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0",
      ),
    ).toBe("Edge on Windows");
    expect(
      labelFromUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1",
      ),
    ).toBe("Safari on iOS");
    expect(labelFromUserAgent("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Firefox/133.0")).toBe(
      "Firefox on Linux",
    );
    expect(
      labelFromUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/131.0 Safari/537"),
    ).toBe("Chrome on macOS");
    expect(labelFromUserAgent("curl/8.0")).toBe("Browser on unknown OS");
  });
});

describe("web-sessions endpoint", () => {
  test("lists only the user's sessions with auth method, label and the current one marked", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const mine = env.session(user.id);
    await env.joinSession(syncCode, {
      "user-agent": "Mozilla/5.0 (Linux; Android 15) Chrome/131.0",
    });
    env.session(env.user("bob").user.id);
    const res = (await (await mine.get("/api/v1/web-sessions")).json()) as {
      items: { id: string; authMethod: string; label: string; current: boolean }[];
    };
    expect(res.items.map((i) => [i.authMethod, i.label, i.current]).sort()).toEqual([
      ["oidc", "test", true],
      ["sync_code", "Chrome on Android", false],
    ]);
  });

  test("signing out yourself needs no fresh login; others do; other users' sessions are 404", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const { session: phone } = await env.joinSession(syncCode);
    const { session: tablet } = await env.joinSession(syncCode);
    if (!phone || !tablet) throw new Error("no session");
    const items = (await (await phone.get("/api/v1/web-sessions")).json()) as {
      items: { id: string; current: boolean }[];
    };
    const phoneId = items.items.find((i) => i.current)?.id ?? "";
    const tabletId = items.items.find((i) => !i.current)?.id ?? "";
    const refused = await phone.send("DELETE", `/api/v1/web-sessions/${tabletId}`);
    expect([refused.status, await refused.json()]).toEqual([403, { code: "fresh_login_required" }]);

    const bob = env.session(env.user("bob").user.id);
    expect((await bob.send("DELETE", `/api/v1/web-sessions/${tabletId}`)).status).toBe(404);

    const fresh = env.session(user.id);
    expect((await fresh.send("DELETE", `/api/v1/web-sessions/${tabletId}`)).status).toBe(200);
    expect((await tablet.get("/api/v1/auth/me")).status).toBe(401);
    expect((await phone.send("DELETE", `/api/v1/web-sessions/${phoneId}`)).status).toBe(200);
    expect((await phone.get("/api/v1/auth/me")).status).toBe(401);
  });
});

describe("auth/join", () => {
  test("is rate-limited per IP with Retry-After, and the limit refills over time", async () => {
    const env = setup({ env: { JOIN_RATE_PER_MINUTE: "2" } });
    const { syncCode } = env.user();
    const statuses: number[] = [];
    let retryAfter: string | null = null;
    for (let i = 0; i < 3; i++) {
      const { res } = await env.joinSession(syncCode);
      statuses.push(res.status);
      retryAfter = res.headers.get("retry-after");
    }
    expect(statuses).toEqual([200, 200, 429]);
    expect(retryAfter).toBe("30");
    env.setClock(env.now() + 30_000);
    expect((await env.joinSession(syncCode)).res.status).toBe(200);
  });

  test("the Origin check comes before the rate limit and the code check", async () => {
    const env = setup();
    const res = await env.request("/api/v1/auth/join", {
      method: "POST",
      headers: { origin: "https://evil.test" },
      json: { syncCode: env.user().syncCode },
    });
    expect([res.status, await res.json()]).toEqual([403, { code: "bad_origin" }]);
    expect(env.count("sessions")).toBe(0);
  });

  test("validates the body", async () => {
    const env = setup();
    const res = await env.request("/api/v1/auth/join", {
      method: "POST",
      headers: { origin: ORIGIN },
      json: { syncCode: "x".repeat(65) },
    });
    expect(res.status).toBe(422);
  });

  test("a disabled user's code is rejected", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    env.db.query("UPDATE users SET disabled_at = 1 WHERE id = ?").run(user.id);
    expect((await env.joinSession(syncCode)).res.status).toBe(401);
  });
});

describe("sync code", () => {
  test("format: 25 Crockford base32 characters in five groups", () => {
    const codes = new Set(Array.from({ length: 50 }, generateSyncCode));
    expect(codes.size).toBe(50);
    for (const c of codes) expect(c).toMatch(CROCKFORD);
  });

  test("input is case-insensitive, ignores separators and maps look-alikes", () => {
    expect(normalizeSyncCode("7kq2m-9xd4h-trb8w-nzp3f-6cj1e")).toBe("7KQ2M9XD4HTRB8WNZP3F6CJ1E");
    expect(normalizeSyncCode(" 7KQ2M 9XD4H TRB8W NZP3F 6CJ1E ")).toBe("7KQ2M9XD4HTRB8WNZP3F6CJ1E");
    expect(normalizeSyncCode("7KQ2M-9XD4H-TRB8W-NZP3F-6CJIE")).toBe("7KQ2M9XD4HTRB8WNZP3F6CJ1E");
    expect(normalizeSyncCode("7KQ2M-9XD4H-TRB8W-NZP3F-6CJLO")).toBe("7KQ2M9XD4HTRB8WNZP3F6CJ10");
    expect(normalizeSyncCode("7KQ2M-9XD4H-TRB8W-NZP3F-6CJ1")).toBeNull();
    expect(normalizeSyncCode("7KQ2M-9XD4H-TRB8W-NZP3F-6CJ1EE")).toBeNull();
    expect(normalizeSyncCode("7KQ2M-9XD4H-TRB8W-NZP3F-6CJ1U")).toBeNull();
  });

  test("stored hashed and encrypted; shown again only with the same APP_SECRET", () => {
    const env = setup();
    const { user, syncCode } = env.user();
    expect(syncCode).toMatch(CROCKFORD);
    const row = env.db
      .query<{ code_hash: string; code_ciphertext: string }, []>(
        "SELECT code_hash, code_ciphertext FROM sync_codes",
      )
      .get();
    expect(row?.code_hash).not.toContain(syncCode.replaceAll("-", ""));
    expect(row?.code_ciphertext).not.toContain(syncCode.replaceAll("-", ""));
    expect(showSyncCode(env.db, env.ctx.config.appSecret, user.id)).toBe(syncCode);
    expect(() => showSyncCode(env.db, "y".repeat(40), user.id)).toThrow();
    expect(showSyncCode(env.db, env.ctx.config.appSecret, 999)).toBeNull();
    expect(userBySyncCode(env.db, syncCode.toLowerCase().replaceAll("-", " "))).toBe(user.id);
    expect(userBySyncCode(env.db, "nonsense")).toBeNull();
  });

  test("reset invalidates the old code immediately; keys and sessions keep working", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    const { session: phone } = await env.joinSession(syncCode);
    const s = env.session(user.id);
    const reset = (await (
      await s.send("POST", "/api/v1/sync-code/reset", { signOutEverything: false })
    ).json()) as { code: string; joinUrl: string };
    expect(reset.code).toMatch(CROCKFORD);
    expect(reset.code).not.toBe(syncCode);
    expect(reset.joinUrl).toBe(`${ORIGIN}/join#${reset.code}`);
    expect((await env.joinSession(syncCode)).res.status).toBe(401);
    expect((await env.joinSession(reset.code)).res.status).toBe(200);
    expect((await hello(env, key.apiKey)).status).toBe(200);
    expect((await phone?.get("/api/v1/auth/me"))?.status).toBe(200);
    expect(((await (await s.get("/api/v1/sync-code")).json()) as { code: string }).code).toBe(
      reset.code,
    );
  });

  test("reset and sign out everything revokes keys and every other session", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    const { session: phone } = await env.joinSession(syncCode);
    const bob = env.user("bob");
    const bobKey = await env.join(bob.syncCode);
    const bobSession = env.session(bob.user.id);
    const s = env.session(user.id);
    expect(
      (await s.send("POST", "/api/v1/sync-code/reset", { signOutEverything: true })).status,
    ).toBe(200);
    expect((await hello(env, key.apiKey)).status).toBe(401);
    expect((await phone?.get("/api/v1/auth/me"))?.status).toBe(401);
    expect((await s.get("/api/v1/auth/me")).status).toBe(200);
    // Other users are untouched.
    expect((await hello(env, bobKey.apiKey)).status).toBe(200);
    expect((await bobSession.get("/api/v1/auth/me")).status).toBe(200);
    expect((await env.join(bob.syncCode)).status).toBe(200);
  });

  test("showing and resetting need a fresh OIDC login; validation is 422", async () => {
    const env = setup();
    const { user } = env.user();
    const stale = env.session(user.id, "oidc", env.now() - FRESH_LOGIN_MS);
    expect((await stale.get("/api/v1/sync-code")).status).toBe(403);
    expect(
      (await stale.send("POST", "/api/v1/sync-code/reset", { signOutEverything: false })).status,
    ).toBe(403);
    const fresh = env.session(user.id);
    expect((await fresh.send("POST", "/api/v1/sync-code/reset", {})).status).toBe(422);
  });

  test("each user's code shows that user's code only", () => {
    const env = setup();
    const a = env.user("alice");
    const b = env.user("bob");
    setSyncCode(env.db, env.ctx.config.appSecret, a.user.id, env.now());
    expect(showSyncCode(env.db, env.ctx.config.appSecret, b.user.id)).toBe(b.syncCode);
    expect(userBySyncCode(env.db, b.syncCode)).toBe(b.user.id);
  });
});

describe("API keys", () => {
  const profileId = (env: TestEnv) =>
    env.db.query<{ id: number }, []>("SELECT id FROM browser_profiles").get()?.id ?? 0;

  test("keys have the documented format and only their hash is stored", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    expect(key.apiKey).toMatch(/^hb_[a-z0-9]{10}_[A-Za-z0-9_-]{43}$/);
    const row = env.db
      .query<{ key_hash: string; prefix: string; scope: string }, []>(
        "SELECT key_hash, prefix, scope FROM api_keys",
      )
      .get();
    expect(key.apiKey).toContain(row?.prefix ?? "-");
    expect(row?.key_hash).not.toContain(key.apiKey.slice(14));
    expect(row?.scope).toBe("ingest");
  });

  test("a key with the right prefix but wrong secret, or a malformed header, is refused", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    const forged = `${key.apiKey.slice(0, 14)}${"A".repeat(43)}`;
    expect((await hello(env, forged)).status).toBe(401);
    for (const authorization of [key.apiKey, `Basic ${key.apiKey}`, "Bearer ", ""]) {
      const res = await env.request("/api/v1/ingest/hello", { headers: { authorization } });
      expect(res.status).toBe(401);
    }
  });

  test("expired keys stop working at their expiry", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const joined = await env.join(syncCode);
    const key = issueKey(
      env.db,
      {
        userId: user.id,
        profileId: profileId(env),
        installationId: joined.installationId,
        expiresAt: env.now() + 60_000,
      },
      env.now(),
    );
    expect((await hello(env, key)).status).toBe(200);
    env.setClock(env.now() + 60_000);
    expect((await hello(env, key)).status).toBe(401);
    expect((await hello(env, joined.apiKey)).status).toBe(200);
  });

  test("records last use and lists keys only for their owner", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    const key = await env.join(syncCode);
    env.setClock(env.now() + 5000);
    await hello(env, key.apiKey);
    const bob = env.user("bob");
    await env.join(bob.syncCode);
    const list = (await (await env.session(user.id).get("/api/v1/devices")).json()) as {
      apiKeys: { id: number; lastUsedAt: number | null; revokedAt: number | null }[];
    };
    expect(list.apiKeys).toHaveLength(1);
    expect(list.apiKeys[0]?.lastUsedAt).toBe(env.now());
  });

  test("revoking: other users' keys are 404, revoking twice is 404", async () => {
    const env = setup();
    const { user, syncCode } = env.user();
    await env.join(syncCode);
    const bob = env.user("bob");
    const bobKey = await env.join(bob.syncCode);
    const bobKeyId = env.db
      .query<{ id: number }, [number]>("SELECT id FROM api_keys WHERE user_id = ?")
      .get(bob.user.id)?.id;
    const s = env.session(user.id);
    expect((await s.send("DELETE", `/api/v1/api-keys/${bobKeyId}`)).status).toBe(404);
    expect((await hello(env, bobKey.apiKey)).status).toBe(200);
    const bs = env.session(bob.user.id);
    expect((await bs.send("DELETE", `/api/v1/api-keys/${bobKeyId}`)).status).toBe(200);
    expect((await bs.send("DELETE", `/api/v1/api-keys/${bobKeyId}`)).status).toBe(404);
    expect((await bs.send("DELETE", "/api/v1/api-keys/abc")).status).toBe(422);
  });

  test("per-key token bucket: burst, 429 with Retry-After, refill; keys are limited separately", async () => {
    const env = setup({ env: { INGEST_RATE_PER_MINUTE: "60" } });
    const { syncCode } = env.user();
    const a = await env.join(syncCode);
    const b = await env.join(syncCode);
    const statuses: number[] = [];
    for (let i = 0; i < 16; i++) statuses.push((await hello(env, a.apiKey)).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(15);
    const limited = await hello(env, a.apiKey);
    expect([limited.status, limited.headers.get("retry-after")]).toEqual([429, "1"]);
    expect((await hello(env, b.apiKey)).status).toBe(200);
    env.setClock(env.now() + 1000);
    expect((await hello(env, a.apiKey)).status).toBe(200);
    expect((await hello(env, a.apiKey)).status).toBe(429);
  });

  test("an ingest key can't read history, stats, settings, devices or the session API", async () => {
    const env = setup();
    const key = await env.join(env.user().syncCode);
    for (const path of [
      "/api/v1/visits",
      "/api/v1/visits/export",
      "/api/v1/stats/summary",
      "/api/v1/stats/timeline",
      "/api/v1/preferences",
      "/api/v1/exclusions",
      "/api/v1/categories",
      "/api/v1/devices",
      "/api/v1/tabs/open",
      "/api/v1/sync-code",
      "/api/v1/web-sessions",
      "/api/v1/data/export",
      "/api/v1/auth/me",
      "/api/v1/admin/users",
      "/api/docs/json",
    ]) {
      const res = await env.ingest(key.apiKey, path);
      expect([path, res.status]).toEqual([path, 401]);
    }
    const write = await env.ingest(key.apiKey, "/api/v1/visits", {
      method: "DELETE",
      headers: { origin: ORIGIN },
      json: {},
    });
    expect(write.status).toBe(401);
  });

  test("a session cookie can't be used for ingest", async () => {
    const env = setup();
    const { user } = env.user();
    const s = env.session(user.id);
    const res = await env.request("/api/v1/ingest/events", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${s.token}`, origin: ORIGIN },
      json: { installationId: "x".repeat(10), sentAt: T0, events: [ev.sessionStart("s", T0)] },
    });
    expect(res.status).toBe(401);
  });
});
