import type { Database } from "bun:sqlite";
import type { HostIconsUpload } from "@hb/shared/telemetry";
import { matchesExclusion, type ExclusionRule } from "@hb/shared/url";
import type { IngestPrincipal } from "../auth/apiKeys.ts";

function exclusionsOf(db: Database, p: IngestPrincipal) {
  return db
    .query<ExclusionRule, [number, number]>(
      "SELECT kind, value FROM exclusion_rules WHERE user_id = ? AND (profile_id IS NULL OR profile_id = ?)",
    )
    .all(p.userId, p.profileId);
}

/** Hosts with visits but no icon, in host order after `after`; excluded hosts are skipped but still advance the cursor. */
export function missingIcons(db: Database, p: IngestPrincipal, after: string, limit: number) {
  const rows = db
    .query<{ host: string; url: string }, [number, string, number]>(
      `SELECT h.hostname AS host,
         (SELECT u.url FROM visits v JOIN urls u ON u.id = v.url_id
          WHERE v.user_id = ?1 AND v.host_id = h.id ORDER BY v.started_at DESC LIMIT 1) AS url
       FROM hosts h
       WHERE h.hostname > ?2
         AND EXISTS (SELECT 1 FROM visits v WHERE v.user_id = ?1 AND v.host_id = h.id)
         AND NOT EXISTS (SELECT 1 FROM host_icons hi WHERE hi.user_id = ?1 AND hi.host_id = h.id)
       ORDER BY h.hostname LIMIT ?3`,
    )
    .all(p.userId, after, limit);
  const exclusions = exclusionsOf(db, p);
  return {
    items: rows.filter((r) => !exclusions.some((rule) => matchesExclusion(rule, r.host, r.url))),
    next: rows.length === limit ? (rows.at(-1)?.host ?? null) : null,
  };
}

/** Stores icons only for hosts the user visited that still have none; excluded hosts get none. Returns the hosts' ids. */
export function storeHostIcons(db: Database, p: IngestPrincipal, upload: HostIconsUpload) {
  const exclusions = exclusionsOf(db, p);
  const insert = db.query<{ host_id: number }, [number, string, string]>(
    // updated_at 0: a backfilled icon is the weakest source, so any icon a tab reports later replaces it.
    `INSERT INTO host_icons (user_id, host_id, url, updated_at)
     SELECT ?1, h.id, ?3, 0 FROM hosts h
     WHERE h.hostname = ?2 AND EXISTS (SELECT 1 FROM visits v WHERE v.user_id = ?1 AND v.host_id = h.id)
     ON CONFLICT DO NOTHING
     RETURNING host_id`,
  );
  const stored: number[] = [];
  db.transaction(() => {
    for (const icon of upload.icons) {
      const host = icon.host.toLowerCase();
      if (exclusions.some((rule) => matchesExclusion(rule, host, `https://${host}/`))) continue;
      const row = insert.get(p.userId, host, icon.favIconUrl);
      if (row) stored.push(row.host_id);
    }
  })();
  return stored;
}
