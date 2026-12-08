import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const target = join(import.meta.dir, "../apps/server/.env.local");

if (existsSync(target)) {
  process.stdout.write(`dev env: keeping ${target}\n`);
} else {
  const env = {
    NODE_ENV: "development",
    PUBLIC_URL: "http://localhost:8787",
    ALLOW_INSECURE_LOCALHOST: "true",
    HOST: "127.0.0.1",
    PORT: "8787",
    APP_SECRET: randomBytes(32).toString("base64url"),
    DEV_AUTH_USER: "dev",
    DATABASE_PATH: "../../data/dev.db",
    WEB_DIST: "../../dist/web",
    LOG_LEVEL: "debug",
  };
  writeFileSync(
    target,
    Object.entries(env)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(""),
    { mode: 0o600 },
  );
  process.stdout.write(`dev env: wrote ${target}\n`);
}
