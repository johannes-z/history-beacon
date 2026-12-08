import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { randomToken, safeEqual, sha256 } from "../crypto.ts";

export type IngestPrincipal = {
  keyId: number;
  userId: number;
  profileId: number;
  deviceId: number;
  installationId: string;
};

const KEY_RE = /^hb_([a-z0-9]{10})_([A-Za-z0-9_-]{43})$/;

/** Returns the full key; only its SHA-256 is stored, so it is shown exactly once. */
export function issueKey(
  db: Database,
  k: { userId: number; profileId: number; installationId: string; expiresAt: number | null },
  now: number,
): string {
  const prefix = Array.from(
    randomBytes(10),
    (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36],
  ).join("");
  const key = `hb_${prefix}_${randomToken(32)}`;
  db.query(
    `INSERT INTO api_keys (user_id, profile_id, installation_id, prefix, key_hash, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(k.userId, k.profileId, k.installationId, prefix, sha256(key), now, k.expiresAt);
  return key;
}

/** Revocation and expiry are checked on every request (no cache), so they take effect immediately. */
export function authenticateKey(
  db: Database,
  authorization: string | undefined,
  now: number,
): IngestPrincipal | null {
  const key = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : null;
  const match = key ? KEY_RE.exec(key) : null;
  if (!key || !match?.[1]) return null;
  const row = db
    .query<
      {
        id: number;
        user_id: number;
        profile_id: number;
        device_id: number;
        installation_id: string;
        key_hash: string;
      },
      [string, number]
    >(
      `SELECT k.id, k.user_id, k.profile_id, p.device_id, k.installation_id, k.key_hash
       FROM api_keys k
       JOIN browser_profiles p ON p.id = k.profile_id
       JOIN users u ON u.id = k.user_id
       WHERE k.prefix = ?1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ?2)
         AND u.disabled_at IS NULL`,
    )
    .get(match[1], now);
  if (!row || !safeEqual(row.key_hash, sha256(key))) return null;
  db.query("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(now, row.id);
  return {
    keyId: row.id,
    userId: row.user_id,
    profileId: row.profile_id,
    deviceId: row.device_id,
    installationId: row.installation_id,
  };
}

/** For long-lived connections: the key behind an earlier authentication is still usable. */
export function keyActive(db: Database, keyId: number, now: number): boolean {
  return (
    db
      .query<{ one: number }, [number, number]>(
        `SELECT 1 AS one FROM api_keys k JOIN users u ON u.id = k.user_id
         WHERE k.id = ?1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ?2)
           AND u.disabled_at IS NULL`,
      )
      .get(keyId, now) !== null
  );
}

export function revokeInstallationKeys(db: Database, installationId: string, now: number) {
  db.query(
    "UPDATE api_keys SET revoked_at = ? WHERE installation_id = ? AND revoked_at IS NULL",
  ).run(now, installationId);
}
