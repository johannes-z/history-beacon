import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Logger } from "../log.ts";
import init from "./migrations/0001_init.sql" with { type: "text" };
import hostIcons from "./migrations/0002_host_icons.sql" with { type: "text" };
import serverSettings from "./migrations/0003_server_settings.sql" with { type: "text" };
import syncedVisitKey from "./migrations/0004_synced_visit_key.sql" with { type: "text" };
import syncedMinuteDedup from "./migrations/0005_synced_minute_dedup.sql" with { type: "text" };
import queryIndexes from "./migrations/0006_query_indexes.sql" with { type: "text" };

type Migration = { version: number; name: string; sql: string };

export const MIGRATIONS: Migration[] = [
  { version: 1, name: "init", sql: init },
  { version: 2, name: "host_icons", sql: hostIcons },
  { version: 3, name: "server_settings", sql: serverSettings },
  { version: 4, name: "synced_visit_key", sql: syncedVisitKey },
  { version: 5, name: "synced_minute_dedup", sql: syncedMinuteDedup },
  { version: 6, name: "query_indexes", sql: queryIndexes },
];

export function openDatabase(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = NORMAL");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA busy_timeout = 5000");
  // The 2 MiB default cache thrashes on index-heavy deletes and large sorts; this is at most 64 MiB per process (one connection each).
  db.run("PRAGMA cache_size = -65536");
  db.run("PRAGMA temp_store = MEMORY");
  return db;
}

export function currentVersion(db: Database): number {
  db.run(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)",
  );
  const row = db
    .query<{ v: number | null }, []>("SELECT max(version) AS v FROM schema_migrations")
    .get();
  return row?.v ?? 0;
}

export function isMigrated(db: Database, migrations = MIGRATIONS): boolean {
  return currentVersion(db) === Math.max(...migrations.map((m) => m.version));
}

/** Deletes all but the newest pre-migration backup of the database at `path`. */
function pruneBackups(path: string, log: Logger): void {
  const dir = dirname(path);
  const prefix = `${basename(path)}.pre-v`;
  const backups = readdirSync(dir)
    .map((name) => ({ name, at: /-(\d+)\.bak$/.exec(name)?.[1] }))
    .filter((b) => b.name.startsWith(prefix) && b.at !== undefined)
    .sort((a, b) => Number(b.at) - Number(a.at));
  for (const old of backups.slice(1)) {
    const target = join(dir, old.name);
    rmSync(target);
    log.info("old pre-migration backup deleted", { target });
  }
}

/** Applies pending migrations, each in its own transaction, after a VACUUM INTO backup of a non-empty database; keeps only the newest backup. */
export function migrate(
  db: Database,
  opts: { backupPath: string | null; log: Logger; migrations?: Migration[] },
): void {
  const migrations = opts.migrations ?? MIGRATIONS;
  const from = currentVersion(db);
  const pending = migrations.filter((m) => m.version > from).sort((a, b) => a.version - b.version);
  if (from > 0 && pending.length > 0 && opts.backupPath) {
    const target = `${opts.backupPath}.pre-v${pending[0]?.version}-${Date.now()}.bak`;
    db.query("VACUUM INTO ?").run(target);
    opts.log.info("pre-migration backup written", { target });
  }
  for (const m of pending) {
    db.transaction(() => {
      db.run(m.sql);
      db.query("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        m.version,
        m.name,
        Date.now(),
      );
    })();
    opts.log.info("migration applied", { version: m.version, name: m.name });
  }
  if (opts.backupPath) pruneBackups(opts.backupPath, opts.log);
}
