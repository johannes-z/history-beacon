import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { currentVersion } from "../db/db.ts";

const pragma = (db: Database, name: "page_count" | "page_size" | "freelist_count") =>
  db.query<Record<string, number>, []>(`PRAGMA ${name}`).get()?.[name] ?? 0;

/** Server-wide size and row counts; shown to administrators only. */
export function systemMetrics(db: Database) {
  const pageSize = pragma(db, "page_size");
  // Virtual (FTS) tables and their shadow tables only mirror rows counted elsewhere.
  const tables = db
    .query<{ name: string }, []>(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    )
    .all()
    .map(({ name }) => ({
      name,
      rows:
        db
          .query<{ n: number }, []>(`SELECT count(*) AS n FROM "${name.replaceAll('"', '""')}"`)
          .get()?.n ?? 0,
    }))
    .sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name));
  // A missing WAL file (in-memory database, or after a checkpoint on close) is size 0.
  const wal =
    db.filename && db.filename !== ":memory:"
      ? statSync(`${db.filename}-wal`, { throwIfNoEntry: false })
      : undefined;
  return {
    database: {
      sizeBytes: pragma(db, "page_count") * pageSize,
      freeBytes: pragma(db, "freelist_count") * pageSize,
      walBytes: wal?.size ?? 0,
      schemaVersion: currentVersion(db),
      sqliteVersion: db.query<{ v: string }, []>("SELECT sqlite_version() AS v").get()?.v ?? "",
    },
    runtime: { bunVersion: Bun.version, uptimeMs: Math.round(process.uptime() * 1000) },
    tables,
  };
}
