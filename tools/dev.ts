import { watch } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const host = process.env.HOST ?? "127.0.0.1";
const port = process.env.PORT ?? "8787";

/** A free loopback port for the API; only Vite's proxy talks to it. */
async function freeLoopbackPort() {
  // shortcut: another process could take the port before the server listens on it, configure a fixed internal port if that ever happens.
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const address = probe.address();
  await new Promise((done) => probe.close(done));
  if (address === null || typeof address === "string") throw new Error("no loopback port");
  return address.port;
}

const apiPort = await freeLoopbackPort();

function spawnServer() {
  // The env file is already loaded into this process (see the `dev` script); config paths stay relative to apps/server.
  return Bun.spawn(["bun", "src/index.ts"], {
    cwd: join(root, "apps/server"),
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(apiPort) },
    stdio: ["inherit", "inherit", "inherit"],
  });
}

let server = spawnServer();
const vite = Bun.spawn(
  [
    "bun",
    "node_modules/vite/bin/vite.js",
    "--host",
    host,
    "--port",
    port,
    "--clearScreen",
    "false",
  ],
  {
    cwd: join(root, "apps/web"),
    env: { ...process.env, DEV_API_ORIGIN: `http://127.0.0.1:${apiPort}` },
    stdio: ["ignore", "inherit", "inherit"],
  },
);
let pending: Timer | undefined;
// Serialised, so overlapping restarts can't spawn a second server that this script loses track of.
let restarting = Promise.resolve();
let stopping = false;

function restart() {
  restarting = restarting.then(async () => {
    server.kill();
    await server.exited;
    if (!stopping) server = spawnServer();
  });
}

// Vite serves the web sources with Fast Refresh; only API-side sources restart the server.
const watchers = ["apps/server/src", "packages/shared/src"].map((dir) =>
  watch(join(root, dir), { recursive: true }, () => {
    clearTimeout(pending);
    pending = setTimeout(restart, 100);
  }),
);

async function stop() {
  if (stopping) return;
  stopping = true;
  clearTimeout(pending);
  for (const watcher of watchers) watcher.close();
  await restarting;
  // Ctrl+C, Ctrl+Break and closing the terminal reach the children too: let the server's graceful shutdown finish first.
  await Promise.race([Promise.all([server.exited, vite.exited]), Bun.sleep(3000)]);
  server.kill();
  vite.kill();
  await Promise.all([server.exited, vite.exited]);
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const)
  process.on(signal, () => void stop());
// A terminal whose host is killed sends no signal; the broken stdin is the only sign it's gone.
if (process.stdin.isTTY)
  process.stdin
    .on("end", () => void stop())
    .on("error", () => void stop())
    .resume();
// Without Vite there is no web app: stop the server too instead of leaving the port half-served.
void vite.exited.then(() => void stop());
