import { afterAll, beforeAll, expect, test } from "bun:test";
import { SESSION_COOKIE } from "../src/auth/sessions.ts";
import { ev, ORIGIN, setup, T0 } from "./helpers.ts";

// app.handle() skips Bun's native router; routes with typed path params broke only on a listening server.
const env = setup();
const server = env.app.listen({ hostname: "127.0.0.1", port: 0 });
let headers: Record<string, string> = {};

beforeAll(async () => {
  const { user, syncCode } = env.user();
  const key = await env.join(syncCode);
  await env.send(key, [ev.sessionStart("s1", T0), ev.visit("v1", T0, "https://a.com/")]);
  const s = env.session(user.id);
  headers = { cookie: `${SESSION_COOKIE}=${s.token}`, origin: ORIGIN, "x-csrf-token": s.csrfToken };
});

afterAll(() => server.stop());

const url = (path: string) => `http://127.0.0.1:${server.server?.port}${path}`;

test("routes with numeric path params work on a listening server", async () => {
  const visit = await fetch(url("/api/v1/visits/1"), { headers });
  expect(visit.status).toBe(200);
  const rename = await fetch(url("/api/v1/devices/1"), {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ name: "Renamed" }),
  });
  expect(rename.status).toBe(200);
  expect((await fetch(url("/api/v1/visits/999"), { headers })).status).toBe(404);
});
