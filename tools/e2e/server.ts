import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const REPO = join(import.meta.dir, "../..");

function run(cmd: string[], cwd: string) {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed`);
}

let webBuilt = false;
/** Several e2e files run in one `bun test` process; the web bundle is built once for all of them. */
export function buildWeb() {
  if (webBuilt) return;
  run(["bun", "run", "build"], join(REPO, "apps/web"));
  webBuilt = true;
}

export async function waitFor<T>(
  what: string,
  probe: () => Promise<T | null | undefined>,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== null && value !== undefined) return value;
    await Bun.sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" ? Reflect.get(value, key) : undefined;
}

export function stringField(value: unknown, key: string): string {
  const v = field(value, key);
  if (typeof v !== "string") throw new Error(`missing string ${key}`);
  return v;
}

export function numberField(value: unknown, key: string): number {
  const v = field(value, key);
  if (typeof v !== "number") throw new Error(`missing number ${key}`);
  return v;
}

export function arrayField(value: unknown, key: string): unknown[] {
  const v = field(value, key);
  if (!Array.isArray(v)) throw new Error(`missing array ${key}`);
  return v;
}

/** A signed-in web session against the test server, with the CSRF header the API requires. */
export type Session = {
  cookie: string;
  get: (path: string) => Promise<unknown>;
  send: (method: string, path: string, body?: unknown) => Promise<unknown>;
};

export async function signIn(origin: string): Promise<Session> {
  const login = await fetch(`${origin}/api/v1/auth/login?returnTo=/`, { redirect: "manual" });
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  if (!cookie) throw new Error("no session cookie: the server needs DEV_AUTH_USER");
  const call = async (method: string, path: string, csrf: string, body?: unknown) => {
    const res = await fetch(`${origin}/api/v1${path}`, {
      method,
      headers: {
        cookie,
        origin,
        "x-csrf-token": csrf,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${await res.text()}`);
    return res.json();
  };
  const csrf = stringField(await call("GET", "/auth/me", ""), "csrfToken");
  return {
    cookie,
    get: (path) => call("GET", path, csrf),
    send: (method, path, body) => call(method, path, csrf, body),
  };
}

export type TestServer = { origin: string; port: number; stop: () => Promise<void> };

/** A dev-mode server on its own port and temporary database, signed in through DEV_AUTH_USER. */
export async function startServer(port: number): Promise<TestServer> {
  const origin = `http://localhost:${port}`;
  const temp = mkdtempSync(join(tmpdir(), "hb-e2e-"));
  const server = Bun.spawn(["bun", "apps/server/src/index.ts"], {
    cwd: REPO,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PUBLIC_URL: origin,
      ALLOW_INSECURE_LOCALHOST: "true",
      HOST: "127.0.0.1",
      PORT: String(port),
      APP_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e-secret",
      DEV_AUTH_USER: "e2e",
      DATABASE_PATH: join(temp, "e2e.db"),
      WEB_DIST: join(REPO, "dist/web"),
      LOG_LEVEL: "warn",
      // Seeding joins several browsers and phones within a minute.
      JOIN_RATE_PER_MINUTE: "100",
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  await waitFor(
    "server",
    async () => (await fetch(`${origin}/api/health`).catch(() => null))?.ok || null,
  );
  return {
    origin,
    port,
    stop: async () => {
      server.kill();
      await server.exited;
      rmSync(temp, { recursive: true, force: true });
    },
  };
}

/** The generator's multi-week history for two browsers (see tools/generate.ts). */
export function generateHistory(origin: string, days: number) {
  run(["bun", "generate.ts", "--server", origin, "--days", String(days)], join(REPO, "tools"));
}
