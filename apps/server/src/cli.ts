import { randomUUID } from "node:crypto";
import { issueKey } from "./auth/apiKeys.ts";
import { loadConfig } from "./config.ts";
import { runRetention } from "./data/retention.ts";
import { migrate, openDatabase } from "./db/db.ts";
import { createDevice, createProfile } from "./devices/repo.ts";
import { createLogger } from "./log.ts";
import { upsertUser } from "./users.ts";

const USAGE = `Usage: bun src/cli.ts <command>
  migrate                         apply pending migrations
  backup <file>                   consistent online backup (VACUUM INTO)
  recalculate                     rebuild visits.foreground_ms/active_ms from intervals
  retention                       apply retention periods now
  create-key <subject> [device]   create a user (issuer "cli") with a device and print an ingest key (testing)`;

const [command, ...args] = process.argv.slice(2);
const config = loadConfig();
const log = createLogger(config.logLevel);
const db = openDatabase(config.databasePath);
const out = (s: string) => process.stdout.write(`${s}\n`);

switch (command) {
  case "migrate":
    migrate(db, { backupPath: config.databasePath, log });
    break;
  case "backup": {
    const file = args[0];
    if (!file) throw new Error("backup needs a target file");
    db.query("VACUUM INTO ?").run(file);
    out(`Backup written to ${file}`);
    break;
  }
  case "recalculate": {
    migrate(db, { backupPath: config.databasePath, log });
    const r = db.run(`UPDATE visits SET
      foreground_ms = (SELECT coalesce(sum(ended_at - started_at), 0) FROM activity_intervals WHERE visit_id = visits.id AND state IN ('active', 'idle')),
      active_ms = (SELECT coalesce(sum(ended_at - started_at), 0) FROM activity_intervals WHERE visit_id = visits.id AND state = 'active')
      WHERE source IN ('navigation', 'observed')`);
    out(`Recalculated ${r.changes} visits`);
    break;
  }
  case "retention":
    migrate(db, { backupPath: config.databasePath, log });
    out(`Deleted ${runRetention(db, Date.now())} visits`);
    break;
  case "create-key": {
    const subject = args[0];
    if (!subject) throw new Error("create-key needs a subject");
    migrate(db, { backupPath: config.databasePath, log });
    const now = Date.now();
    const user = upsertUser(
      db,
      config.appSecret,
      { issuer: "cli", subject, email: null, name: subject, isAdmin: false },
      now,
    );
    const deviceId = createDevice(
      db,
      user.id,
      { kind: "tracked", detectedName: args[1] ?? "CLI device", platform: null },
      now,
    );
    const installationId = randomUUID();
    const profileId = createProfile(
      db,
      {
        userId: user.id,
        deviceId,
        installationId,
        report: { detectedProfileName: "Default", browser: "other", browserVersion: "" },
      },
      now,
    );
    out(`installationId: ${installationId}`);
    out(
      `apiKey: ${issueKey(db, { userId: user.id, profileId, installationId, expiresAt: null }, now)}`,
    );
    break;
  }
  default:
    out(USAGE);
    process.exitCode = command ? 1 : 0;
}
db.close();
