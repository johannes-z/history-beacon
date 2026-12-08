import type { Database } from "bun:sqlite";
import { registrableDomain } from "@hb/shared/url";

type PageRef = { pageId: number; urlId: number; hostId: number; domainId: number };

/** Interns the URL, host, domain and title strings and returns the (URL, title) page. */
export function internPage(db: Database, url: string, title: string): PageRef {
  const hostname = new URL(url).hostname.toLowerCase();
  const id = (sql: string, ...params: (string | number)[]) => {
    const row = db.query<{ id: number }, (string | number)[]>(sql).get(...params);
    if (!row) throw new Error(`intern failed: ${sql}`);
    return row.id;
  };
  const domainId = id(
    "INSERT INTO domains (name) VALUES (?) ON CONFLICT (name) DO UPDATE SET name = excluded.name RETURNING id",
    registrableDomain(hostname),
  );
  const hostId = id(
    "INSERT INTO hosts (hostname, domain_id) VALUES (?, ?) ON CONFLICT (hostname) DO UPDATE SET hostname = excluded.hostname RETURNING id",
    hostname,
    domainId,
  );
  const urlId = id(
    "INSERT INTO urls (url, host_id) VALUES (?, ?) ON CONFLICT (url) DO UPDATE SET url = excluded.url RETURNING id",
    url,
    hostId,
  );
  const titleId = id(
    "INSERT INTO titles (text) VALUES (?) ON CONFLICT (text) DO UPDATE SET text = excluded.text RETURNING id",
    title,
  );
  const pageId = id(
    "INSERT INTO pages (url_id, title_id) VALUES (?, ?) ON CONFLICT DO UPDATE SET url_id = excluded.url_id RETURNING id",
    urlId,
    titleId,
  );
  return { pageId, urlId, hostId, domainId };
}

/** Removes interned strings no longer referenced, so deleted history leaves no URLs or titles behind. */
export function pruneOrphans(db: Database) {
  db.run(`DELETE FROM pages WHERE id NOT IN (SELECT page_id FROM visits)
          AND id NOT IN (SELECT page_id FROM synced_tabs)`);
  db.run(`DELETE FROM titles WHERE id NOT IN (SELECT title_id FROM pages)
          AND id NOT IN (SELECT title_id FROM title_snapshots)`);
  db.run("DELETE FROM urls WHERE id NOT IN (SELECT url_id FROM pages)");
  // An icon would still tell which site the user visited.
  db.run(`DELETE FROM host_icons WHERE NOT EXISTS (
            SELECT 1 FROM visits v WHERE v.user_id = host_icons.user_id AND v.host_id = host_icons.host_id)`);
  db.run(`DELETE FROM hosts WHERE id NOT IN (SELECT host_id FROM urls)
          AND id NOT IN (SELECT host_id FROM visits)`);
  db.run(`DELETE FROM domains WHERE id NOT IN (SELECT domain_id FROM hosts)
          AND id NOT IN (SELECT domain_id FROM domain_categories)
          AND id NOT IN (SELECT domain_id FROM purges WHERE domain_id IS NOT NULL)`);
}
