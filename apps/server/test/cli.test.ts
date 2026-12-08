import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { authenticateKey } from "../src/auth/apiKeys.ts";
import { currentVersion, MIGRATIONS } from "../src/db/db.ts";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const dir = mkdtempSync(join(tmpdir(), "hb-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const dbPath = join(dir, "data", "history.db");

/** Runs the CLI in the temp dir so no project .env file is loaded. */
function cli(...args: string[]) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^(NODE_ENV|DEV_AUTH_USER|OIDC_|DATABASE_PATH|APP_SECRET)/.test(k))
      env[k] = v;
  }
  const p = Bun.spawnSync([process.execPath, CLI, ...args], {
    cwd: dir,
    env: {
      ...env,
      PUBLIC_URL: "https://hist.test",
      APP_SECRET: "c".repeat(40),
      OIDC_ISSUER: "https://idp.test",
      OIDC_CLIENT_ID: "hist",
      DATABASE_PATH: dbPath,
      LOG_LEVEL: "error",
    },
  });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

function withDb<T>(fn: (db: Database) => T): T {
  const db = new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

describe("cli", () => {
  test("usage without a command, exit 1 for an unknown command", () => {
    const usage = cli();
    expect(usage.code).toBe(0);
    expect(usage.out).toContain("Usage: bun src/cli.ts <command>");
    const unknown = cli("frobnicate");
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("create-key");
  });

  test("migrate creates the schema", () => {
    expect(cli("migrate").code).toBe(0);
    expect(withDb((db) => currentVersion(db))).toBe(MIGRATIONS.length);
  });

  test("create-key prints a working, installation-bound ingest key", () => {
    const r = cli("create-key", "tester", "Test box");
    expect(r.code).toBe(0);
    const installationId = /installationId: (\S+)/.exec(r.out)?.[1];
    const apiKey = /apiKey: (\S+)/.exec(r.out)?.[1];
    expect(apiKey).toMatch(/^hb_[a-z0-9]{10}_/);
    const principal = withDb((db) => authenticateKey(db, `Bearer ${apiKey}`, Date.now()));
    expect(principal?.installationId).toBe(installationId ?? "-");
    expect(
      withDb((db) =>
        db
          .query(
            "SELECT u.issuer, u.subject, d.name FROM users u JOIN devices d ON d.user_id = u.id",
          )
          .get(),
      ),
    ).toEqual({ issuer: "cli", subject: "tester", name: "Test box" });
    expect(cli("create-key").code).not.toBe(0);
  });

  test("recalculate rebuilds durations from intervals", () => {
    withDb((db) => {
      const p = db
        .query<{ id: number; user_id: number }, []>("SELECT id, user_id FROM browser_profiles")
        .get();
      if (!p) throw new Error("no profile");
      db.run("INSERT INTO domains (name) VALUES ('r.com')");
      db.run("INSERT INTO hosts (hostname, domain_id) VALUES ('r.com', last_insert_rowid())");
      db.run("INSERT INTO urls (url, host_id) VALUES ('https://r.com/', last_insert_rowid())");
      db.run("INSERT INTO titles (text) VALUES ('R')");
      db.run(
        "INSERT INTO pages (url_id, title_id) VALUES ((SELECT id FROM urls WHERE url = 'https://r.com/'), (SELECT id FROM titles WHERE text = 'R'))",
      );
      db.query(
        `INSERT INTO visits (profile_id, user_id, client_id, page_id, url_id, host_id, started_at, transition, source, foreground_ms, active_ms, received_at)
         SELECT ?1, ?2, 'r1', p.id, p.url_id, u.host_id, 0, 'link', 'navigation', 999, 999, 0 FROM pages p JOIN urls u ON u.id = p.url_id WHERE u.url = 'https://r.com/'`,
      ).run(p.id, p.user_id);
      db.query(
        `INSERT INTO activity_intervals (profile_id, user_id, client_id, visit_id, started_at, ended_at, state)
         VALUES (?1, ?2, 'i1', (SELECT id FROM visits WHERE client_id = 'r1'), 0, 100, 'active'),
                (?1, ?2, 'i2', (SELECT id FROM visits WHERE client_id = 'r1'), 100, 150, 'idle')`,
      ).run(p.id, p.user_id);
    });
    const r = cli("recalculate");
    expect([r.code, r.out.trim()]).toEqual([0, "Recalculated 1 visits"]);
    expect(
      withDb((db) =>
        db.query("SELECT foreground_ms, active_ms FROM visits WHERE client_id = 'r1'").get(),
      ),
    ).toEqual({
      foreground_ms: 150,
      active_ms: 100,
    });
  });

  test("retention reports deleted visits", () => {
    const r = cli("retention");
    expect([r.code, r.out.trim()]).toEqual([0, "Deleted 0 visits"]);
  });

  test("backup writes a consistent copy with VACUUM INTO", () => {
    const target = join(dir, "backup.db");
    const r = cli("backup", target);
    expect([r.code, r.out.trim()]).toEqual([0, `Backup written to ${target}`]);
    expect(existsSync(target)).toBe(true);
    const copy = new Database(target, { readonly: true });
    expect(copy.query("SELECT count(*) AS c FROM visits").get()).toEqual({ c: 1 });
    copy.close();
    expect(cli("backup").code).not.toBe(0);
  });
});
