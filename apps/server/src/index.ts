import { createApp } from "./app.ts";
import { createOidc } from "./auth/oidc.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { scheduleRetention } from "./data/retention.ts";
import { migrate, openDatabase } from "./db/db.ts";
import { createLiveHub, type LiveHub } from "./live/hub.ts";
import { createLogger } from "./log.ts";

const SHUTDOWN_GRACE_MS = 5_000;

/** Closes live sockets, which clients reconnect, then gives in-flight requests the grace period before cutting them. */
export async function stopServing(
  app: ReturnType<typeof createApp>,
  live: LiveHub,
  graceMs = SHUTDOWN_GRACE_MS,
): Promise<void> {
  // A graceful stop waits for every open socket, and live sockets never end by themselves.
  live.closeAll(1001, "server_shutdown");
  await Promise.race([app.stop(), Bun.sleep(graceMs)]);
  if (app.server) await app.stop(true);
}

function start() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configuration error: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
  const log = createLogger(config.logLevel);
  const db = openDatabase(config.databasePath);
  migrate(db, { backupPath: config.databasePath === ":memory:" ? null : config.databasePath, log });
  const now = () => Date.now();
  const ctx = { db, config, log, now, live: createLiveHub(now) };
  const oidc = config.oidc
    ? createOidc(config.oidc, config.appSecret, config.allowInsecureLocalhost)
    : null;
  if (config.devAuthUser)
    log.warn("DEV_AUTH_USER is set: anyone on this machine can sign in without OIDC");

  const app = createApp(ctx, oidc).listen({
    hostname: config.host,
    port: config.port,
    maxRequestBodySize: 1_100_000,
  });
  log.info("listening", {
    host: config.host,
    port: config.port,
    publicUrl: config.publicUrl.origin,
  });

  const stopRetention = scheduleRetention(ctx);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info("shutting down", { signal });
    stopRetention();
    await stopServing(app, ctx.live);
    db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

if (import.meta.main) start();
