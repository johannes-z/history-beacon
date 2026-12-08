import { randomBytes } from "node:crypto";
import type { Database } from "bun:sqlite";
import { decrypt, encrypt, sha256 } from "../crypto.ts";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PURPOSE = "sync-code";

/** 125 random bits as 25 Crockford base32 characters in five groups. */
export function generateSyncCode(): string {
  const bytes = randomBytes(25);
  const chars = Array.from(bytes, (b) => ALPHABET[b & 31]).join("");
  return chars.match(/.{5}/g)?.join("-") ?? chars;
}

/** Case-insensitive, ignores separators, and maps Crockford look-alikes (I/L → 1, O → 0). */
export function normalizeSyncCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  if (s.length !== 25 || [...s].some((c) => !ALPHABET.includes(c))) return null;
  return s;
}

function format(normalized: string) {
  return normalized.match(/.{5}/g)?.join("-") ?? normalized;
}

export function setSyncCode(db: Database, secret: string, userId: number, now: number): string {
  const code = generateSyncCode();
  const normalized = normalizeSyncCode(code);
  if (!normalized) throw new Error("generated sync code is invalid");
  db.query(
    `INSERT INTO sync_codes (user_id, code_hash, code_ciphertext, created_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT (user_id) DO UPDATE SET code_hash = ?2, code_ciphertext = ?3, reset_at = ?4`,
  ).run(userId, sha256(normalized), encrypt(secret, PURPOSE, normalized), now);
  return code;
}

export function showSyncCode(db: Database, secret: string, userId: number): string | null {
  const row = db
    .query<{ code_ciphertext: string }, [number]>(
      "SELECT code_ciphertext FROM sync_codes WHERE user_id = ?",
    )
    .get(userId);
  if (!row) return null;
  const plain = decrypt(secret, PURPOSE, row.code_ciphertext);
  if (plain === null) throw new Error("sync code can't be decrypted: APP_SECRET changed?");
  return format(plain);
}

export function userBySyncCode(db: Database, input: string): number | null {
  const normalized = normalizeSyncCode(input);
  if (!normalized) return null;
  const row = db
    .query<{ user_id: number }, [string]>(
      `SELECT s.user_id FROM sync_codes s JOIN users u ON u.id = s.user_id
       WHERE s.code_hash = ? AND u.disabled_at IS NULL`,
    )
    .get(sha256(normalized));
  return row?.user_id ?? null;
}
