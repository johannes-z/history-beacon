import type { Database } from "bun:sqlite";
import { randomToken, safeEqual, sha256 } from "../crypto.ts";

export const SESSION_COOKIE = "__Host-hb_session";
export const OIDC_TX_COOKIE = "__Host-hb_oidc";
/** OIDC-only actions need a login no older than this. */
export const FRESH_LOGIN_MS = 15 * 60_000;

export type AuthMethod = "oidc" | "sync_code" | "dev";

type WebSession = {
  idHash: string;
  userId: number;
  authMethod: AuthMethod;
  oidcAuthTime: number | null;
  label: string;
  csrfToken: string;
  isAdmin: boolean;
};

type Limits = { idleMs: number; absoluteMs: number };

export function createSession(
  db: Database,
  s: { userId: number; authMethod: AuthMethod; oidcAuthTime: number | null; label: string },
  limits: Limits,
  now: number,
): { token: string; csrfToken: string } {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  db.query(
    `INSERT INTO sessions (id_hash, user_id, auth_method, oidc_auth_time, label, csrf_token, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sha256(token),
    s.userId,
    s.authMethod,
    s.oidcAuthTime,
    s.label,
    csrfToken,
    now,
    now + limits.absoluteMs,
    now,
  );
  return { token, csrfToken };
}

export function loadSession(
  db: Database,
  token: string | undefined,
  limits: Limits,
  now: number,
): WebSession | null {
  if (!token) return null;
  const idHash = sha256(token);
  const row = db
    .query<
      {
        id_hash: string;
        user_id: number;
        auth_method: AuthMethod;
        oidc_auth_time: number | null;
        label: string;
        csrf_token: string;
        expires_at: number;
        last_seen_at: number;
        is_admin: number;
      },
      [string]
    >(
      `SELECT s.*, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id_hash = ? AND u.disabled_at IS NULL`,
    )
    .get(idHash);
  if (!row) return null;
  if (row.expires_at <= now || row.last_seen_at + limits.idleMs <= now) {
    db.query("DELETE FROM sessions WHERE id_hash = ?").run(idHash);
    return null;
  }
  if (now - row.last_seen_at > 60_000) {
    db.query("UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?").run(now, idHash);
  }
  return {
    idHash,
    userId: row.user_id,
    authMethod: row.auth_method,
    oidcAuthTime: row.oidc_auth_time,
    label: row.label,
    csrfToken: row.csrf_token,
    isAdmin: row.is_admin === 1,
  };
}

/** For long-lived connections; read-only, so an open socket doesn't extend the idle expiry. */
export function sessionActive(db: Database, idHash: string, limits: Limits, now: number): boolean {
  const row = db
    .query<{ expires_at: number; last_seen_at: number }, [string]>(
      `SELECT s.expires_at, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id_hash = ? AND u.disabled_at IS NULL`,
    )
    .get(idHash);
  return row !== null && row.expires_at > now && row.last_seen_at + limits.idleMs > now;
}

export function deleteSession(db: Database, idHash: string) {
  db.query("DELETE FROM sessions WHERE id_hash = ?").run(idHash);
}

export function csrfMatches(session: WebSession, header: string | undefined) {
  return header !== undefined && safeEqual(session.csrfToken, header);
}

/** Dev logins count as fresh: DEV_AUTH_USER only runs on loopback in development. */
export function hasFreshLogin(session: WebSession, now: number) {
  if (session.authMethod === "dev") return true;
  return (
    session.authMethod === "oidc" &&
    session.oidcAuthTime !== null &&
    now - session.oidcAuthTime < FRESH_LOGIN_MS
  );
}

/** A short label for the sessions list, e.g. "Chrome on Android". */
export function labelFromUserAgent(ua: string | undefined): string {
  if (!ua) return "Unknown browser";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = /Android/.test(ua)
    ? "Android"
    : /iPhone|iPad/.test(ua)
      ? "iOS"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "unknown OS";
  return `${browser} on ${os}`;
}
