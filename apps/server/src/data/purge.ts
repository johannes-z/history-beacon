import type { Database } from "bun:sqlite";

/** Rows per transaction: a large purge must not hold the write lock for long. */
// Commits (WAL writes and checkpoints) dominate: 2500 is ~1.5x faster than 1000 at about the same longest batch, ~0.4 s.
export const PURGE_BATCH = 2500;

/** Deletes a user's visits in a time range (optionally of one domain) and blocks their re-delivery; returns the deleted ids. */
export function purge(
  db: Database,
  userId: number,
  p: { from: number; to: number; domain: string | null },
  now: number,
): number[] {
  const domainId = p.domain
    ? (db
        .query<{ id: number }, [string]>("SELECT id FROM domains WHERE name = ?")
        .get(p.domain.toLowerCase())?.id ?? null)
    : null;
  if (p.domain && domainId === null) return [];
  // Recorded before the first batch, so ingest drops events of the range while later batches run.
  db.query(
    "INSERT INTO purges (user_id, from_at, to_at, domain_id, deleted_at) VALUES (?, ?, ?, ?, ?)",
  ).run(userId, p.from, p.to, domainId, now);
  const deleteVisits = db.query<
    { id: number; profileId: number; clientId: string },
    [number, number, number, number | null, number]
  >(
    `DELETE FROM visits WHERE id IN (
       SELECT v.id FROM visits v WHERE v.user_id = ?1 AND v.started_at BETWEEN ?2 AND ?3
         AND (?4 IS NULL OR v.host_id IN (SELECT id FROM hosts WHERE domain_id = ?4))
       LIMIT ?5)
     RETURNING id, profile_id AS profileId, client_id AS clientId`,
  );
  const tombstone = db.query(
    "INSERT OR IGNORE INTO tombstones (profile_id, client_id, deleted_at) VALUES (?, ?, ?)",
  );
  const deleted: number[] = [];
  for (;;) {
    const n = db.transaction(() => {
      const rows = deleteVisits.all(userId, p.from, p.to, domainId, PURGE_BATCH);
      for (const r of rows) {
        tombstone.run(r.profileId, r.clientId, now);
        deleted.push(r.id);
      }
      return rows.length;
    })();
    if (n < PURGE_BATCH) break;
  }
  if (domainId === null) {
    for (const table of ["activity_intervals", "gaps"] as const) {
      const stmt = db.query(
        `DELETE FROM ${table} WHERE id IN (
           SELECT id FROM ${table} WHERE user_id = ? AND started_at BETWEEN ? AND ? LIMIT ?)`,
      );
      let n: number;
      do {
        n = stmt.run(userId, p.from, p.to, PURGE_BATCH).changes;
      } while (n === PURGE_BATCH);
    }
  }
  return deleted;
}
