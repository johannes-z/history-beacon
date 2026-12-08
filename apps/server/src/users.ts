import type { Database } from "bun:sqlite";
import { DEFAULT_PREFERENCES, parsePreferences, type Preferences } from "@hb/shared/preferences";
import { DEFAULT_ALLOWED_PARAMS } from "@hb/shared/url";
import { setSyncCode } from "./auth/syncCode.ts";

type UserRow = {
  id: number;
  issuer: string;
  subject: string;
  email: string | null;
  name: string | null;
  is_admin: number;
  disabled_at: number | null;
};

export function getUser(db: Database, id: number): UserRow | null {
  return db.query<UserRow, [number]>("SELECT * FROM users WHERE id = ?").get(id);
}

/** Creates or updates the user identified by (issuer, subject); a new user also gets defaults and a sync code. */
export function upsertUser(
  db: Database,
  secret: string,
  u: {
    issuer: string;
    subject: string;
    email: string | null;
    name: string | null;
    isAdmin: boolean;
  },
  now: number,
): UserRow {
  return db.transaction(() => {
    const existing = db
      .query<UserRow, [string, string]>("SELECT * FROM users WHERE issuer = ? AND subject = ?")
      .get(u.issuer, u.subject);
    if (existing) {
      db.query("UPDATE users SET email = ?, name = ?, is_admin = ? WHERE id = ?").run(
        u.email,
        u.name,
        u.isAdmin ? 1 : 0,
        existing.id,
      );
      // Disabling a user deletes the sync code; a re-enabled user gets a new one on the next login.
      if (!db.query("SELECT 1 FROM sync_codes WHERE user_id = ?").get(existing.id)) {
        setSyncCode(db, secret, existing.id, now);
      }
      return { ...existing, email: u.email, name: u.name, is_admin: u.isAdmin ? 1 : 0 };
    }
    const created = db
      .query<UserRow, [string, string, string | null, string | null, number, number]>(
        "INSERT INTO users (issuer, subject, email, name, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
      )
      .get(u.issuer, u.subject, u.email, u.name, u.isAdmin ? 1 : 0, now);
    if (!created) throw new Error("user insert returned no row");
    db.query("INSERT INTO preferences (user_id, json) VALUES (?, ?)").run(
      created.id,
      JSON.stringify(DEFAULT_PREFERENCES),
    );
    const insertParam = db.query(
      "INSERT INTO query_param_rules (user_id, domain, param) VALUES (?, ?, ?)",
    );
    for (const r of DEFAULT_ALLOWED_PARAMS) insertParam.run(created.id, r.domain, r.param);
    setSyncCode(db, secret, created.id, now);
    return created;
  })();
}

export function getPreferences(db: Database, userId: number): Preferences {
  const row = db
    .query<{ json: string }, [number]>("SELECT json FROM preferences WHERE user_id = ?")
    .get(userId);
  return parsePreferences(row?.json ?? null);
}
