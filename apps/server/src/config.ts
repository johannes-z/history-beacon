import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { resolve } from "node:path";

const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
const isLogLevel = (v: string): v is LogLevel => (LOG_LEVELS as readonly string[]).includes(v);

export type OidcConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string | null;
  redirectUri: string;
  scopes: string;
  groupsClaim: string;
  allowedGroups: string[];
  allowedUsers: string[];
  adminGroups: string[];
};

export type Config = {
  nodeEnv: string;
  host: string;
  port: number;
  publicUrl: URL;
  databasePath: string;
  webDist: string;
  appSecret: string;
  oidc: OidcConfig | null;
  devAuthUser: string | null;
  allowInsecureLocalhost: boolean;
  trustedProxies: string[];
  sessionIdleMs: number;
  sessionAbsoluteMs: number;
  logLevel: LogLevel;
  clockSkewToleranceMs: number;
  maxIntervalMs: number;
  maxEventAgeMs: number;
  ingestRatePerMinute: number;
  joinRatePerMinute: number;
};

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

function secret(env: Env, name: string, baseDir: string): string | null {
  const file = env[`${name}_FILE`];
  if (file) return readFileSync(resolve(baseDir, file), "utf8").trim();
  return env[name] || null;
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function int(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0)
    throw new ConfigError(`${name} must be a non-negative integer`);
  return n;
}

export function isLoopback(host: string): boolean {
  return host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
}

/** Relative paths in `env` (database, web dist, `*_FILE` secrets) are resolved against `baseDir`. */
export function loadConfig(env: Env = process.env, baseDir = process.cwd()): Config {
  const nodeEnv = env.NODE_ENV ?? "production";
  const host = env.HOST ?? "127.0.0.1";
  const rawPublicUrl = env.PUBLIC_URL;
  if (!rawPublicUrl) throw new ConfigError("PUBLIC_URL is required");
  if (!URL.canParse(rawPublicUrl)) throw new ConfigError("PUBLIC_URL must be an absolute URL");
  const publicUrl = new URL(rawPublicUrl);
  const allowInsecureLocalhost = env.ALLOW_INSECURE_LOCALHOST === "true";
  if (publicUrl.protocol !== "https:") {
    if (!allowInsecureLocalhost || !isLoopback(publicUrl.hostname) || !isLoopback(host)) {
      throw new ConfigError(
        "PUBLIC_URL must use https (http is allowed only with ALLOW_INSECURE_LOCALHOST=true, a loopback PUBLIC_URL and a loopback HOST)",
      );
    }
  }

  const appSecret = secret(env, "APP_SECRET", baseDir);
  if (!appSecret || new TextEncoder().encode(appSecret).length < 32) {
    throw new ConfigError("APP_SECRET (or APP_SECRET_FILE) must be at least 32 bytes");
  }

  const devAuthUser = env.DEV_AUTH_USER || null;
  if (devAuthUser && (nodeEnv !== "development" || !isLoopback(host))) {
    throw new ConfigError("DEV_AUTH_USER requires NODE_ENV=development and a loopback HOST");
  }

  let oidc: OidcConfig | null = null;
  if (env.OIDC_ISSUER) {
    if (!env.OIDC_CLIENT_ID) throw new ConfigError("OIDC_CLIENT_ID is required");
    oidc = {
      issuer: env.OIDC_ISSUER,
      clientId: env.OIDC_CLIENT_ID,
      clientSecret: secret(env, "OIDC_CLIENT_SECRET", baseDir),
      redirectUri: env.OIDC_REDIRECT_URI ?? new URL("/api/v1/auth/callback", publicUrl).toString(),
      scopes: env.OIDC_SCOPES ?? "openid profile email groups",
      groupsClaim: env.OIDC_GROUPS_CLAIM ?? "groups",
      allowedGroups: list(env.OIDC_ALLOWED_GROUPS),
      allowedUsers: list(env.OIDC_ALLOWED_USERS),
      adminGroups: list(env.OIDC_ADMIN_GROUPS),
    };
  } else if (!devAuthUser) {
    throw new ConfigError("OIDC_ISSUER is required (or DEV_AUTH_USER for local development)");
  }

  const logLevel = env.LOG_LEVEL ?? "info";
  if (!isLogLevel(logLevel)) throw new ConfigError("Invalid LOG_LEVEL");

  return {
    nodeEnv,
    host,
    port: int(env, "PORT", 8787),
    publicUrl,
    // Relative paths are resolved once, so later file calls see absolute paths.
    databasePath:
      env.DATABASE_PATH === ":memory:"
        ? ":memory:"
        : resolve(baseDir, env.DATABASE_PATH ?? "./data/history.db"),
    webDist: resolve(baseDir, env.WEB_DIST ?? "./dist/web"),
    appSecret,
    oidc,
    devAuthUser,
    allowInsecureLocalhost,
    trustedProxies: list(env.TRUSTED_PROXIES),
    sessionIdleMs: int(env, "SESSION_IDLE_HOURS", 24 * 14) * 3_600_000,
    sessionAbsoluteMs: int(env, "SESSION_ABSOLUTE_DAYS", 90) * 86_400_000,
    logLevel,
    clockSkewToleranceMs: int(env, "CLOCK_SKEW_TOLERANCE_SECONDS", 120) * 1000,
    maxIntervalMs: int(env, "MAX_INTERVAL_HOURS", 24) * 3_600_000,
    maxEventAgeMs: int(env, "MAX_EVENT_AGE_DAYS", 3650) * 86_400_000,
    ingestRatePerMinute: int(env, "INGEST_RATE_PER_MINUTE", 120),
    joinRatePerMinute: int(env, "JOIN_RATE_PER_MINUTE", 10),
  };
}
