import type { Database } from "bun:sqlite";
import { isRetentionDays, shortensRetention, type RetentionDays } from "@hb/shared/retention";
import type { AppContext } from "../context.ts";
import { pruneOrphans } from "../ingest/pages.ts";
import { publishChanges } from "../live/publish.ts";
import { getPreferences } from "../users.ts";
import { purge } from "./purge.ts";

const DAY = 86_400_000;
const RETENTION_INTERVAL_MS = 3_600_000;
/** Tombstones only need to outlive the extension's maximum queue retention (90 days) plus a margin. */
const TOMBSTONE_TTL_MS = 120 * DAY;
const BATCH_LOG_TTL_MS = 30 * DAY;

type RetentionState = {
  days: RetentionDays;
  lastRun: { at: number; deleted: number } | null;
};

export function getRetention(db: Database): RetentionState {
  const row = db
    .query<{ days: number | null; ranAt: number | null; deleted: number | null }, []>(
      "SELECT retention_days AS days, retention_ran_at AS ranAt, retention_deleted AS deleted FROM server_settings WHERE id = 1",
    )
    .get();
  if (!row) throw new Error("server_settings has no row");
  const { days, ranAt, deleted } = row;
  if (!isRetentionDays(days)) throw new Error(`unsupported retention_days ${days}`);
  return { days, lastRun: ranAt === null ? null : { at: ranAt, deleted: deleted ?? 0 } };
}

/** History started before the cutoff is deleted. */
const retentionCutoff = (days: number, now: number) => now - days * DAY;

/** Visits of all users that a retention of `days` would delete now. */
export function previewRetention(db: Database, days: number, now: number) {
  const cutoff = retentionCutoff(days, now);
  const row = db
    .query<{ visits: number }, [number]>(
      "SELECT count(*) AS visits FROM users u JOIN visits v ON v.user_id = u.id AND v.started_at < ?",
    )
    .get(cutoff);
  return { cutoff, visits: row?.visits ?? 0 };
}

const stricter = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.min(a, b);

/** Applies the server's and each user's retention period, whichever is shorter, and prunes bookkeeping tables. */
export function runRetention(
  db: Database,
  now: number,
  onPurged?: (userId: number, removed: number[]) => void,
): number {
  const serverDays = getRetention(db).days;
  const users = db.query<{ id: number }, []>("SELECT id FROM users").all();
  let deleted = 0;
  for (const u of users) {
    const days = stricter(serverDays, getPreferences(db, u.id).retentionDays);
    if (days !== null) {
      const to = retentionCutoff(days, now) - 1;
      const removed = purge(db, u.id, { from: 0, to, domain: null }, now);
      deleted += removed.length;
      if (removed.length) onPurged?.(u.id, removed);
    }
  }
  db.query("DELETE FROM tombstones WHERE deleted_at < ?").run(now - TOMBSTONE_TTL_MS);
  db.query("DELETE FROM purges WHERE deleted_at < ?").run(now - TOMBSTONE_TTL_MS);
  db.query("DELETE FROM ingest_batches WHERE received_at < ?").run(now - BATCH_LOG_TTL_MS);
  if (deleted) pruneOrphans(db);
  db.query(
    "UPDATE server_settings SET retention_ran_at = ?, retention_deleted = ? WHERE id = 1",
  ).run(now, deleted);
  return deleted;
}

function applyRetention(ctx: AppContext): number {
  const deleted = runRetention(ctx.db, ctx.now(), (userId, removed) =>
    publishChanges(ctx, userId, { kinds: ["visits", "activity"], removed }),
  );
  ctx.log[deleted ? "info" : "debug"]("retention applied", { deletedVisits: deleted });
  return deleted;
}

/** Saves the server-wide period; a shorter one is applied at once instead of within the hour. */
export function setRetention(ctx: AppContext, days: RetentionDays, adminId: number): number {
  const previous = getRetention(ctx.db).days;
  ctx.db.query("UPDATE server_settings SET retention_days = ? WHERE id = 1").run(days);
  ctx.log.info("retention changed", { adminId, from: previous, to: days });
  return shortensRetention(previous, days) ? applyRetention(ctx) : 0;
}

/** Runs retention now and then every `everyMs`; returns a function that stops it. */
export function scheduleRetention(ctx: AppContext, everyMs = RETENTION_INTERVAL_MS): () => void {
  const run = () => {
    try {
      applyRetention(ctx);
    } catch (err) {
      // A failed run (e.g. a busy database) must not stop the server; the next run retries.
      ctx.log.error("retention failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
  run();
  const timer = setInterval(run, everyMs);
  return () => clearInterval(timer);
}
