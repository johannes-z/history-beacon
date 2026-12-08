import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { currentVersion, isMigrated, migrate, MIGRATIONS, openDatabase } from "../src/db/db.ts";
import { createLogger } from "../src/log.ts";
import { setup } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "hb-serving-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const dist = join(dir, "web");
mkdirSync(join(dist, "assets"), { recursive: true });
writeFileSync(
  join(dist, "index.html"),
  '<!doctype html><style nonce="__CSP_NONCE__"></style><meta name="n" content="__CSP_NONCE__">',
);
writeFileSync(join(dist, "assets", "app-abcdef12.js"), "console.log(1)");
writeFileSync(join(dist, "robots.txt"), "User-agent: *");
writeFileSync(join(dir, "secret.txt"), "outside the web root");

describe("static web app", () => {
  const env = setup({ env: { WEB_DIST: dist } });

  test("index.html gets a fresh CSP nonce per response and is never cached", async () => {
    const a = await env.request("/");
    const b = await env.request("/");
    const html = await a.text();
    const nonce = /nonce="([^"]+)"/.exec(html)?.[1] ?? "";
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(html).not.toContain("__CSP_NONCE__");
    expect(html).toContain(`content="${nonce}"`);
    expect(a.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(a.headers.get("cache-control")).toBe("no-store");
    const csp = a.headers.get("content-security-policy") ?? "";
    expect(csp).toContain(`style-src 'self' 'nonce-${nonce}'`);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(/nonce="([^"]+)"/.exec(await b.text())?.[1]).not.toBe(nonce);
    expect(a.headers.get("referrer-policy")).toBe("no-referrer");
    expect(a.headers.get("x-content-type-options")).toBe("nosniff");
    expect(a.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  test("client-side routes fall back to index.html, also /index.html itself", async () => {
    for (const path of ["/history", "/settings/devices", "/join", "/index.html"]) {
      const res = await env.request(path);
      expect([path, res.status, res.headers.get("cache-control")]).toEqual([path, 200, "no-store"]);
      expect(await res.text()).toStartWith("<!doctype html>");
    }
  });

  test("hashed assets are immutable, other files revalidate", async () => {
    const asset = await env.request("/assets/app-abcdef12.js");
    expect([asset.status, asset.headers.get("cache-control")]).toEqual([
      200,
      "public, max-age=31536000, immutable",
    ]);
    expect(await asset.text()).toBe("console.log(1)");
    const robots = await env.request("/robots.txt");
    expect([robots.status, robots.headers.get("cache-control")]).toEqual([200, "no-cache"]);
  });

  test("unknown /api paths are JSON 404s, never the SPA", async () => {
    for (const path of ["/api", "/api/", "/api/v2/visits", "/api/v1/nope"]) {
      const res = await env.request(path);
      expect([path, res.status, await res.json()]).toEqual([path, 404, { code: "not_found" }]);
    }
  });

  test("paths can't escape the web root", async () => {
    for (const path of ["/..%2fsecret.txt", "/assets/..%2f..%2fsecret.txt", "/%2e%2e/secret.txt"]) {
      const text = await (await env.request(path)).text();
      expect([path, text.includes("outside the web root")]).toEqual([path, false]);
    }
  });

  test("503 when the web app isn't built", async () => {
    const missing = setup({ env: { WEB_DIST: join(dir, "nothing") } });
    const res = await missing.request("/history");
    expect([res.status, await res.json()]).toEqual([503, { code: "web_not_built" }]);
  });
});

describe("probes", () => {
  test("ready is 503 until migrations are applied", async () => {
    const env = setup();
    const raw = new Database(":memory:");
    const app = createApp({ ...env.ctx, db: raw }, null);
    const probe = () => app.handle(new Request("http://localhost/api/ready"));
    const before = await probe();
    expect([before.status, await before.json()]).toEqual([503, { status: "migrations_pending" }]);
    migrate(raw, { backupPath: null, log: createLogger("error") });
    expect(await (await probe()).json()).toEqual({ status: "ready" });
    expect(await (await app.handle(new Request("http://localhost/api/health"))).json()).toEqual({
      status: "ok",
    });
  });
});

describe("migrations on disk", () => {
  const log = createLogger("error");

  test("a non-empty database is backed up with VACUUM INTO before migrating; current is a no-op", () => {
    const path = join(dir, "db", "history.db");
    const db = openDatabase(path);
    migrate(db, { backupPath: path, log });
    expect(readdirSync(join(dir, "db")).filter((f) => f.endsWith(".bak"))).toEqual([]);
    db.run("INSERT INTO domains (name) VALUES ('kept.com')");
    migrate(db, { backupPath: path, log });
    expect(readdirSync(join(dir, "db")).filter((f) => f.endsWith(".bak"))).toEqual([]);
    const next = { version: MIGRATIONS.length + 1, name: "noop", sql: "CREATE TABLE marker (x);" };
    migrate(db, { backupPath: path, log, migrations: [...MIGRATIONS, next] });
    expect(isMigrated(db, [...MIGRATIONS, next])).toBe(true);
    expect(isMigrated(db)).toBe(false);
    db.close();
    const backups = readdirSync(join(dir, "db")).filter((f) => f.endsWith(".bak"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toStartWith(`history.db.pre-v${next.version}-`);
    const backup = new Database(join(dir, "db", backups[0] ?? ""), { readonly: true });
    expect(currentVersion(backup)).toBe(MIGRATIONS.length);
    expect(backup.query("SELECT name FROM domains").all()).toEqual([{ name: "kept.com" }]);
    backup.close();
  });

  test("only the newest pre-migration backup of the database is kept", () => {
    const folder = join(dir, "pruned");
    const path = join(folder, "history.db");
    const db = openDatabase(path);
    migrate(db, { backupPath: null, log });
    const unrelated = ["other.db.pre-v1-500.bak", "manual.bak"];
    for (const name of ["history.db.pre-v1-1000.bak", "history.db.pre-v2-2000.bak", ...unrelated])
      writeFileSync(join(folder, name), "");
    const backups = () =>
      readdirSync(folder)
        .filter((f) => f.endsWith(".bak"))
        .sort();

    migrate(db, { backupPath: path, log });
    expect(backups()).toEqual(["history.db.pre-v2-2000.bak", ...unrelated].sort());

    const next = { version: MIGRATIONS.length + 1, name: "noop", sql: "CREATE TABLE marker (x);" };
    migrate(db, { backupPath: path, log, migrations: [...MIGRATIONS, next] });
    db.close();
    const left = backups().filter((f) => !unrelated.includes(f));
    expect(left).toHaveLength(1);
    expect(left[0]).toStartWith(`history.db.pre-v${next.version}-`);
  });

  test("openDatabase enables WAL and foreign keys", () => {
    const db = openDatabase(join(dir, "pragmas", "x.db"));
    expect(db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(db.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.close();
  });

  test("FTS5 with the trigram tokenizer is available", () => {
    const db = new Database(":memory:");
    migrate(db, { backupPath: null, log });
    db.run("INSERT INTO domains (name) VALUES ('a.com')");
    db.run("INSERT INTO hosts (hostname, domain_id) VALUES ('a.com', 1)");
    db.run("INSERT INTO urls (url, host_id) VALUES ('https://a.com/x', 1)");
    db.run("INSERT INTO titles (text) VALUES ('Hello World')");
    db.run("INSERT INTO pages (url_id, title_id) VALUES (1, 1)");
    expect(
      db.query("SELECT rowid FROM pages_fts WHERE pages_fts MATCH ?").all('"llo wor"'),
    ).toEqual([{ rowid: 1 }]);
  });
});
