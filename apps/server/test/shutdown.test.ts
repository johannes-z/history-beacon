import { expect, test } from "bun:test";
import { DEVICE_LIVE_PATH, WEB_LIVE_PATH } from "@hb/shared/live";
import { SESSION_COOKIE } from "../src/auth/sessions.ts";
import { stopServing } from "../src/index.ts";
import { ORIGIN, setup } from "./helpers.ts";

function connect(port: number | undefined, path: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
  const opened = new Promise<void>((resolve) => (ws.onopen = () => resolve()));
  const closed = new Promise<number>((resolve) => (ws.onclose = (e) => resolve(e.code)));
  return { opened, closed };
}

test("stopping closes live sockets as going away instead of waiting for them", async () => {
  const env = setup();
  const { user } = env.user();
  const s = env.session(user.id);
  const app = env.app.listen({ hostname: "127.0.0.1", port: 0 });
  const web = connect(app.server?.port, WEB_LIVE_PATH, {
    cookie: `${SESSION_COOKIE}=${s.token}`,
    origin: ORIGIN,
  });
  await web.opened;

  const started = performance.now();
  await stopServing(app, env.ctx.live, 10_000);
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(await web.closed).toBe(1001);
  expect(app.server).toBeNull();
});

test("connections still open after the grace period are cut", async () => {
  const env = setup();
  const app = env.app.listen({ hostname: "127.0.0.1", port: 0 });
  // Not yet authenticated, so the live hub doesn't know it.
  const device = connect(app.server?.port, DEVICE_LIVE_PATH);
  await device.opened;

  const started = performance.now();
  await stopServing(app, env.ctx.live, 100);
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(app.server).toBeNull();
  await device.closed;
});
