import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ConfigError, isLoopback, loadConfig } from "../src/config.ts";

const BASE = {
  PUBLIC_URL: "https://hist.example",
  APP_SECRET: "s".repeat(32),
  OIDC_ISSUER: "https://idp.example",
  OIDC_CLIENT_ID: "hist",
};

const dir = mkdtempSync(join(tmpdir(), "hb-config-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fails = (env: Record<string, string | undefined>, message: RegExp) =>
  expect(() => loadConfig(env)).toThrow(message);

describe("config", () => {
  test("defaults", () => {
    const c = loadConfig(BASE);
    expect(c).toMatchObject({
      nodeEnv: "production",
      host: "127.0.0.1",
      port: 8787,
      appSecret: "s".repeat(32),
      devAuthUser: null,
      allowInsecureLocalhost: false,
      trustedProxies: [],
      sessionIdleMs: 14 * 86_400_000,
      sessionAbsoluteMs: 90 * 86_400_000,
      logLevel: "info",
      clockSkewToleranceMs: 120_000,
      maxIntervalMs: 86_400_000,
      maxEventAgeMs: 3650 * 86_400_000,
      ingestRatePerMinute: 120,
      joinRatePerMinute: 10,
      databasePath: resolve("./data/history.db"),
      webDist: resolve("./dist/web"),
    });
    expect(c.publicUrl.origin).toBe("https://hist.example");
    expect(c.oidc).toEqual({
      issuer: "https://idp.example",
      clientId: "hist",
      clientSecret: null,
      redirectUri: "https://hist.example/api/v1/auth/callback",
      scopes: "openid profile email groups",
      groupsClaim: "groups",
      allowedGroups: [],
      allowedUsers: [],
      adminGroups: [],
    });
  });

  test("relative paths resolve against the given base directory", () => {
    const secretFile = join(dir, "base-secret");
    writeFileSync(secretFile, "b".repeat(32));
    const c = loadConfig(
      {
        ...BASE,
        APP_SECRET: undefined,
        APP_SECRET_FILE: "base-secret",
        DATABASE_PATH: "../db/dev.db",
        WEB_DIST: "web",
      },
      dir,
    );
    expect(c.appSecret).toBe("b".repeat(32));
    expect(c.databasePath).toBe(resolve(dir, "../db/dev.db"));
    expect(c.webDist).toBe(resolve(dir, "web"));
  });

  test("lists, numbers and OIDC options are parsed", () => {
    const c = loadConfig({
      ...BASE,
      OIDC_ALLOWED_GROUPS: " a, b ,,c ",
      OIDC_ALLOWED_USERS: "x@example.com",
      OIDC_ADMIN_GROUPS: "admins",
      OIDC_GROUPS_CLAIM: "roles",
      OIDC_SCOPES: "openid",
      OIDC_REDIRECT_URI: "https://other.example/cb",
      OIDC_CLIENT_SECRET: "shh",
      TRUSTED_PROXIES: "10.0.0.0/8, 192.168.1.1",
      SESSION_IDLE_HOURS: "2",
      SESSION_ABSOLUTE_DAYS: "3",
      PORT: "9000",
      DATABASE_PATH: ":memory:",
    });
    expect(c.oidc).toMatchObject({
      allowedGroups: ["a", "b", "c"],
      allowedUsers: ["x@example.com"],
      adminGroups: ["admins"],
      groupsClaim: "roles",
      scopes: "openid",
      redirectUri: "https://other.example/cb",
      clientSecret: "shh",
    });
    expect(c.trustedProxies).toEqual(["10.0.0.0/8", "192.168.1.1"]);
    expect([c.sessionIdleMs, c.sessionAbsoluteMs, c.port]).toEqual([
      2 * 3_600_000,
      3 * 86_400_000,
      9000,
    ]);
    expect(c.databasePath).toBe(":memory:");
  });

  test("PUBLIC_URL is required and must be absolute", () => {
    fails({ ...BASE, PUBLIC_URL: undefined }, /PUBLIC_URL is required/);
    fails({ ...BASE, PUBLIC_URL: "hist.example" }, /absolute URL/);
  });

  test("http PUBLIC_URL needs ALLOW_INSECURE_LOCALHOST with loopback URL and bind address", () => {
    fails({ ...BASE, PUBLIC_URL: "http://localhost:8787" }, /must use https/);
    fails(
      { ...BASE, PUBLIC_URL: "http://hist.example", ALLOW_INSECURE_LOCALHOST: "true" },
      /must use https/,
    );
    fails(
      {
        ...BASE,
        PUBLIC_URL: "http://localhost:8787",
        ALLOW_INSECURE_LOCALHOST: "true",
        HOST: "0.0.0.0",
      },
      /must use https/,
    );
    fails(
      { ...BASE, PUBLIC_URL: "http://localhost:8787", ALLOW_INSECURE_LOCALHOST: "1" },
      /must use https/,
    );
    const ok = loadConfig({
      ...BASE,
      PUBLIC_URL: "http://127.0.0.1:8787",
      ALLOW_INSECURE_LOCALHOST: "true",
    });
    expect(ok.allowInsecureLocalhost).toBe(true);
  });

  test("APP_SECRET must have at least 32 bytes", () => {
    fails({ ...BASE, APP_SECRET: undefined }, /APP_SECRET/);
    fails({ ...BASE, APP_SECRET: "s".repeat(31) }, /at least 32 bytes/);
    // Bytes, not characters: 11 three-byte characters are 33 bytes.
    expect(loadConfig({ ...BASE, APP_SECRET: "€".repeat(11) }).appSecret).toBe("€".repeat(11));
  });

  test("*_FILE variants are read and trimmed, and take precedence", () => {
    const secretFile = join(dir, "app_secret");
    writeFileSync(secretFile, `${"f".repeat(40)}\n`);
    const clientSecretFile = join(dir, "client_secret");
    writeFileSync(clientSecretFile, "from-file\n");
    const c = loadConfig({
      ...BASE,
      APP_SECRET: "e".repeat(40),
      APP_SECRET_FILE: secretFile,
      OIDC_CLIENT_SECRET_FILE: clientSecretFile,
    });
    expect(c.appSecret).toBe("f".repeat(40));
    expect(c.oidc?.clientSecret).toBe("from-file");

    const shortFile = join(dir, "short");
    writeFileSync(shortFile, "short\n");
    fails({ ...BASE, APP_SECRET: undefined, APP_SECRET_FILE: shortFile }, /at least 32 bytes/);
    expect(() => loadConfig({ ...BASE, APP_SECRET_FILE: join(dir, "missing") })).toThrow();
  });

  test("DEV_AUTH_USER only in development on a loopback bind address", () => {
    const dev = { ...BASE, OIDC_ISSUER: undefined, DEV_AUTH_USER: "dev" };
    fails(dev, /DEV_AUTH_USER requires/);
    fails({ ...dev, NODE_ENV: "production" }, /DEV_AUTH_USER requires/);
    fails({ ...dev, NODE_ENV: "development", HOST: "0.0.0.0" }, /DEV_AUTH_USER requires/);
    fails({ ...dev, NODE_ENV: "development", HOST: "192.168.1.5" }, /DEV_AUTH_USER requires/);
    const c = loadConfig({ ...dev, NODE_ENV: "development", HOST: "::1" });
    expect([c.devAuthUser, c.oidc]).toEqual(["dev", null]);
  });

  test("OIDC settings are required unless DEV_AUTH_USER is used", () => {
    fails({ ...BASE, OIDC_ISSUER: undefined }, /OIDC_ISSUER is required/);
    fails({ ...BASE, OIDC_CLIENT_ID: undefined }, /OIDC_CLIENT_ID is required/);
  });

  test("numbers must be non-negative integers; LOG_LEVEL must be known", () => {
    for (const PORT of ["-1", "1.5", "abc"]) fails({ ...BASE, PORT }, /PORT must be/);
    fails({ ...BASE, SESSION_IDLE_HOURS: "x" }, /SESSION_IDLE_HOURS/);
    expect(loadConfig({ ...BASE, PORT: "" }).port).toBe(8787);
    fails({ ...BASE, LOG_LEVEL: "verbose" }, /LOG_LEVEL/);
    expect(loadConfig({ ...BASE, LOG_LEVEL: "debug" }).logLevel).toBe("debug");
  });

  test("errors are ConfigErrors", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
  });

  test("isLoopback", () => {
    for (const h of ["localhost", "127.0.0.1", "127.1.2.3", "::1"])
      expect(isLoopback(h)).toBe(true);
    for (const h of ["0.0.0.0", "128.0.0.1", "127.example.com", "localhost.example.com", "::"]) {
      expect(isLoopback(h)).toBe(false);
    }
  });
});
