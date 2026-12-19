import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { safeReturnTo } from "../src/auth/routes.ts";
import { OIDC_TX_COOKIE, SESSION_COOKIE } from "../src/auth/sessions.ts";
import { ORIGIN, setCookie, setup, type TestEnv } from "./helpers.ts";
import { startIdp, type Tamper, type TestIdp } from "./idp.ts";

let idp: TestIdp;
let idpWithExtras: TestIdp;

beforeAll(async () => {
  idp = await startIdp();
  idpWithExtras = await startIdp({ endSession: true, userinfo: true });
});
afterAll(() => {
  idp.stop();
  idpWithExtras.stop();
});

function oidcEnv(env: Record<string, string> = {}, provider = idp) {
  const e = setup({
    env: { OIDC_ISSUER: provider.issuer, ALLOW_INSECURE_LOCALHOST: "true", ...env },
    oidc: true,
  });
  // openid-client checks token times against the real clock; the app's clock must agree.
  e.setClock(Date.now());
  return e;
}

type LoginOptions = {
  returnTo?: string;
  fresh?: boolean;
  tamper?: Tamper;
  state?: string;
  userinfo?: Record<string, unknown>;
  cookie?: string;
  provider?: TestIdp;
  beforeCallback?: () => void;
};

async function login(
  env: TestEnv,
  claims: { sub: string } & Record<string, unknown>,
  o: LoginOptions = {},
) {
  const params = new URLSearchParams();
  if (o.returnTo !== undefined) params.set("returnTo", o.returnTo);
  if (o.fresh) params.set("fresh", "1");
  const start = await env.request(`/api/v1/auth/login?${params}`);
  expect(start.status).toBe(302);
  const authorizationUrl = start.headers.get("location") ?? "";
  const tx = setCookie(start, OIDC_TX_COOKIE);
  const callback = (o.provider ?? idp).authorize(authorizationUrl, claims, o);
  o.beforeCallback?.();
  const cookies = [tx ? `${OIDC_TX_COOKIE}=${tx}` : null, o.cookie ?? null].filter(Boolean);
  const res = await env.request(callback, { headers: { cookie: cookies.join("; ") } });
  return {
    start,
    authorizationUrl,
    res,
    location: res.headers.get("location"),
    session: setCookie(res, SESSION_COOKIE),
  };
}

async function me(env: TestEnv, token: string) {
  const res = await env.request("/api/v1/auth/me", {
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
  });
  return {
    status: res.status,
    body: (await res.json()) as {
      user: { id: number; name: string | null; email: string | null; isAdmin: boolean };
      csrfToken: string;
      authMethod: string;
      freshLogin: boolean;
      oidcAvailable: boolean;
    },
  };
}

describe("OIDC login", () => {
  test("authorization request uses PKCE S256, state, nonce and an encrypted Lax transaction cookie", async () => {
    const env = oidcEnv();
    const res = await env.request("/api/v1/auth/login?returnTo=/history");
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.origin + url.pathname).toBe(`${idp.issuer}/authorize`);
    expect(url.searchParams.get("client_id")).toBe("hist");
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/v1/auth/callback`);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")?.length).toBe(43);
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("nonce")).toBeTruthy();
    expect(url.searchParams.get("scope")).toBe("openid profile email groups");
    expect(url.searchParams.has("max_age")).toBe(false);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${OIDC_TX_COOKIE}=`));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Max-Age=600/i);
    // The transaction is encrypted: neither state nor the return path is readable.
    const tx = setCookie(res, OIDC_TX_COOKIE) ?? "";
    expect(tx).not.toContain(url.searchParams.get("state") ?? "-");
    expect(decodeURIComponent(tx)).not.toContain("/history");
  });

  test("fresh=1 asks the IdP for a sign-in as recent as the server's fresh-login window", async () => {
    const env = oidcEnv();
    const res = await env.request("/api/v1/auth/login?fresh=1");
    expect(new URL(res.headers.get("location") ?? "").searchParams.get("max_age")).toBe("900");
  });

  test("a successful callback creates the user and a fresh OIDC session, then redirects to returnTo", async () => {
    const env = oidcEnv();
    const r = await login(
      env,
      { sub: "u-1", email: "ann@example.com", name: "Ann" },
      { returnTo: "/history?q=x" },
    );
    expect(r.res.status).toBe(302);
    expect(r.location).toBe("/history?q=x");
    const cookie = r.res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    // The transaction cookie is single use.
    expect(setCookie(r.res, OIDC_TX_COOKIE)).toBe("");
    const m = await me(env, r.session ?? "");
    expect(m.body).toMatchObject({
      user: { name: "Ann", email: "ann@example.com", isAdmin: false },
      authMethod: "oidc",
      freshLogin: true,
      oidcAvailable: true,
    });
    const user = env.db
      .query<{ issuer: string; subject: string }, []>("SELECT issuer, subject FROM users")
      .get();
    expect(user).toEqual({ issuer: idp.issuer, subject: "u-1" });
    // The first login creates the user's device network: a sync code exists.
    expect(env.count("sync_codes")).toBe(1);
    expect(idp.tokenRequests.at(-1)?.get("client_id")).toBe("hist");
  });

  test("a second login of the same (iss, sub) reuses the user and updates its profile", async () => {
    const env = oidcEnv();
    await login(env, { sub: "u-1", name: "Ann" });
    await login(env, { sub: "u-1", name: "Ann B." });
    expect(env.db.query("SELECT name FROM users").all()).toEqual([{ name: "Ann B." }]);
  });

  test("an old auth_time is not a fresh login", async () => {
    const env = oidcEnv();
    const r = await login(env, { sub: "u-1" }, { tamper: { authAgeSeconds: 20 * 60 } });
    expect((await me(env, r.session ?? "")).body.freshLogin).toBe(false);
  });

  test.each([
    ["state mismatch", { state: "forged" }],
    ["nonce mismatch", { tamper: { nonce: "forged" } }],
    ["wrong issuer", { tamper: { iss: "https://evil.example" } }],
    ["wrong audience", { tamper: { aud: "someone-else" } }],
  ] as const)("rejects %s without creating a session or user", async (_name, o) => {
    const env = oidcEnv();
    const r = await login(env, { sub: "u-1" }, o);
    expect(r.location).toBe("/?auth_error=failed");
    expect(r.session).toBeNull();
    expect(env.count("users")).toBe(0);
    expect(env.count("sessions")).toBe(0);
  });

  test("a missing or expired transaction cookie is rejected", async () => {
    const env = oidcEnv();
    const start = await env.request("/api/v1/auth/login");
    const callback = idp.authorize(start.headers.get("location") ?? "", { sub: "u-1" });
    const missing = await env.request(callback);
    expect(missing.headers.get("location")).toBe("/?auth_error=missing_transaction");

    const expired = await login(
      env,
      { sub: "u-1" },
      {
        beforeCallback: () => env.setClock(env.now() + 601_000),
      },
    );
    expect(expired.location).toBe("/?auth_error=transaction_expired");
    expect(env.count("sessions")).toBe(0);
  });

  test("a transaction cookie encrypted with another APP_SECRET is rejected", async () => {
    const env = oidcEnv();
    const other = oidcEnv({ APP_SECRET: "y".repeat(40) });
    const start = await other.request("/api/v1/auth/login");
    const callback = idp.authorize(start.headers.get("location") ?? "", { sub: "u-1" });
    const res = await env.request(callback, {
      headers: { cookie: `${OIDC_TX_COOKIE}=${setCookie(start, OIDC_TX_COOKIE)}` },
    });
    expect(res.headers.get("location")).toBe("/?auth_error=missing_transaction");
  });

  test("open redirects in returnTo are neutralized", async () => {
    const env = oidcEnv();
    for (const returnTo of [
      "https://evil.example/",
      "//evil.example/x",
      "/\\evil.example",
      "javascript:alert(1)",
    ]) {
      const r = await login(env, { sub: "u-1" }, { returnTo });
      expect(r.location).toBe("/");
    }
  });

  test("safeReturnTo keeps only same-origin relative paths", () => {
    expect(safeReturnTo(undefined)).toBe("/");
    expect(safeReturnTo("")).toBe("/");
    expect(safeReturnTo("/dashboard?from=1#x")).toBe("/dashboard?from=1#x");
    expect(safeReturnTo("//evil.example")).toBe("/");
    expect(safeReturnTo("/\\evil.example")).toBe("/");
    expect(safeReturnTo("https://evil.example")).toBe("/");
    expect(safeReturnTo("history")).toBe("/");
  });
});

describe("OIDC access control", () => {
  test("allowed groups and users restrict who may sign in", async () => {
    const env = oidcEnv({
      OIDC_ALLOWED_GROUPS: "staff, family",
      OIDC_ALLOWED_USERS: "boss@example.com",
    });
    expect((await login(env, { sub: "a", groups: ["guests"] })).location).toBe(
      "/?auth_error=not_allowed",
    );
    expect((await login(env, { sub: "b" })).location).toBe("/?auth_error=not_allowed");
    expect((await login(env, { sub: "c", groups: ["family"] })).location).toBe("/");
    expect((await login(env, { sub: "d", email: "boss@example.com" })).location).toBe("/");
    expect((await login(env, { sub: "e", preferred_username: "boss@example.com" })).location).toBe(
      "/",
    );
    expect(env.db.query("SELECT subject FROM users ORDER BY subject").all()).toEqual([
      { subject: "c" },
      { subject: "d" },
      { subject: "e" },
    ]);
  });

  test("allowed users match the subject", async () => {
    const env = oidcEnv({ OIDC_ALLOWED_USERS: "u-42" });
    expect((await login(env, { sub: "u-42" })).location).toBe("/");
    expect((await login(env, { sub: "u-43" })).location).toBe("/?auth_error=not_allowed");
  });

  test("a configurable groups claim, given as a string, grants admin", async () => {
    const env = oidcEnv({ OIDC_GROUPS_CLAIM: "roles", OIDC_ADMIN_GROUPS: "hist-admins" });
    const admin = await login(env, { sub: "a", roles: "users hist-admins" });
    expect((await me(env, admin.session ?? "")).body.user.isAdmin).toBe(true);
    const user = await login(env, { sub: "b", groups: ["hist-admins"] });
    expect((await me(env, user.session ?? "")).body.user.isAdmin).toBe(false);
  });

  test("admin status follows the groups of the latest login", async () => {
    const env = oidcEnv({ OIDC_ADMIN_GROUPS: "admins" });
    await login(env, { sub: "a", groups: ["admins"] });
    const later = await login(env, { sub: "a", groups: [] });
    expect((await me(env, later.session ?? "")).body.user.isAdmin).toBe(false);
  });

  test("groups missing from the ID token are read from userinfo", async () => {
    const env = oidcEnv({ OIDC_ALLOWED_GROUPS: "staff" }, idpWithExtras);
    const r = await login(
      env,
      { sub: "a" },
      {
        provider: idpWithExtras,
        userinfo: { groups: ["staff"], email: "a@example.com" },
      },
    );
    expect(r.location).toBe("/");
    expect((await me(env, r.session ?? "")).body.user.email).toBe("a@example.com");
  });

  test("a disabled user can't sign in", async () => {
    const env = oidcEnv();
    await login(env, { sub: "a" });
    env.db.run("UPDATE users SET disabled_at = 1");
    const r = await login(env, { sub: "a" });
    expect(r.location).toBe("/?auth_error=disabled");
    expect(r.session).toBeNull();
  });
});

describe("OIDC sessions", () => {
  test("login rotates the session: the previous session is deleted", async () => {
    const env = oidcEnv();
    const first = await login(env, { sub: "a" });
    const second = await login(
      env,
      { sub: "a" },
      {
        cookie: `${SESSION_COOKIE}=${first.session}`,
      },
    );
    expect(second.session).not.toBe(first.session);
    expect((await me(env, first.session ?? "")).status).toBe(401);
    expect((await me(env, second.session ?? "")).status).toBe(200);
    expect(env.count("sessions")).toBe(1);
  });

  test("logout deletes the session server-side and returns the IdP's end-session URL", async () => {
    const env = oidcEnv({}, idpWithExtras);
    const r = await login(env, { sub: "a" }, { provider: idpWithExtras });
    const { csrfToken } = (await me(env, r.session ?? "")).body;
    const s = env.client(r.session ?? "", csrfToken);
    const out = await s.send("POST", "/api/v1/auth/logout");
    const { logoutUrl } = (await out.json()) as { logoutUrl: string | null };
    const url = new URL(logoutUrl ?? "");
    expect(url.origin + url.pathname).toBe(`${idpWithExtras.issuer}/logout`);
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe(ORIGIN);
    expect(url.searchParams.get("client_id")).toBe("hist");
    expect(setCookie(out, SESSION_COOKIE)).toBe("");
    expect((await me(env, r.session ?? "")).status).toBe(401);
    expect(env.count("sessions")).toBe(0);
  });

  test("logout without an end-session endpoint, or of a sync-code session, returns no URL", async () => {
    const env = oidcEnv();
    const r = await login(env, { sub: "a" });
    const { csrfToken } = (await me(env, r.session ?? "")).body;
    const out = await env.client(r.session ?? "", csrfToken).send("POST", "/api/v1/auth/logout");
    expect(await out.json()).toEqual({ logoutUrl: null });

    const withExtras = oidcEnv({}, idpWithExtras);
    const { user, syncCode } = withExtras.user();
    expect(user.id).toBeGreaterThan(0);
    const { session } = await withExtras.joinSession(syncCode);
    const res = await session?.send("POST", "/api/v1/auth/logout");
    expect(await res?.json()).toEqual({ logoutUrl: null });
  });

  test("logout needs Origin and the CSRF token", async () => {
    const env = oidcEnv();
    const r = await login(env, { sub: "a" });
    const res = await env.request("/api/v1/auth/logout", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${r.session}`, origin: ORIGIN },
    });
    expect(res.status).toBe(403);
    expect((await me(env, r.session ?? "")).status).toBe(200);
  });
});

describe("dev login", () => {
  test("DEV_AUTH_USER signs in without OIDC as an admin with a fresh login", async () => {
    const env = setup({
      env: { OIDC_ISSUER: "", NODE_ENV: "development", DEV_AUTH_USER: "dev" },
    });
    const res = await env.request("/api/v1/auth/login?returnTo=/settings");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/settings");
    const m = await me(env, setCookie(res, SESSION_COOKIE) ?? "");
    expect(m.body).toMatchObject({
      authMethod: "dev",
      freshLogin: true,
      oidcAvailable: true,
      user: { name: "dev", isAdmin: true },
    });
  });

  test("without an OIDC client the callback just goes home", async () => {
    const env = setup();
    const res = await env.request("/api/v1/auth/callback?code=x&state=y");
    expect([res.status, res.headers.get("location")]).toEqual([302, "/"]);
    expect(env.count("sessions")).toBe(0);
  });
});
