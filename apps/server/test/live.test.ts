import { afterEach, describe, expect, test } from "bun:test";
import { DEVICE_LIVE_PATH, LIVE_CLOSE, WEB_LIVE_PATH } from "@hb/shared/live";
import { SESSION_COOKIE } from "../src/auth/sessions.ts";
import { ev, ORIGIN, setup, T0, type TestEnv } from "./helpers.ts";

type Socket = {
  messages: unknown[];
  opened: Promise<boolean>;
  closed: Promise<{ code: number; reason: string }>;
  next(): Promise<unknown>;
  send(message: unknown): Promise<void>;
  close(): void;
};

const servers: { stop(): void }[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});

function listen(env: TestEnv) {
  const app = env.app.listen({ hostname: "127.0.0.1", port: 0 });
  servers.push({ stop: () => void app.stop(true) });
  const port = app.server?.port;
  if (!port) throw new Error("server not listening");
  return (path: string, headers: Record<string, string> = {}): Socket => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    const messages: unknown[] = [];
    const waiting: ((m: unknown) => void)[] = [];
    ws.onmessage = (e) => {
      const message: unknown = JSON.parse(String(e.data));
      const waiter = waiting.shift();
      if (waiter) waiter(message);
      else messages.push(message);
    };
    const opened = new Promise<boolean>((resolve) => {
      ws.onopen = () => resolve(true);
      ws.onerror = () => resolve(false);
    });
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      ws.onclose = (e) => resolve({ code: e.code, reason: e.reason });
    });
    return {
      messages,
      opened,
      closed,
      next: () => {
        const queued = messages.shift();
        return queued !== undefined
          ? Promise.resolve(queued)
          : new Promise((resolve) => waiting.push(resolve));
      },
      send: async (message) => {
        if (!(await opened)) throw new Error("socket did not open");
        ws.send(JSON.stringify(message));
      },
      close: () => ws.close(),
    };
  };
}

async function device(env: TestEnv) {
  const { user, syncCode } = env.user();
  const key = await env.join(syncCode);
  return { user, key };
}

const auth = (key: { apiKey: string; installationId: string }) => ({
  type: "auth",
  apiKey: key.apiKey,
  installationId: key.installationId,
});

const webHeaders = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}`, origin: ORIGIN });

describe("device socket", () => {
  test("acknowledges each event by id after ingest; re-delivery is a duplicate", async () => {
    const env = setup();
    const { key } = await device(env);
    const socket = listen(env)(DEVICE_LIVE_PATH);
    expect(await socket.opened).toBe(true);
    await socket.send(auth(key));
    expect(await socket.next()).toEqual({ type: "ready", serverTime: env.now() });

    const events = [ev.sessionStart("s1", T0), ev.visit("v1", T0 + 1000, "https://a.com/")];
    const batch = { installationId: key.installationId, sentAt: env.now(), events };
    await socket.send({ type: "events", batch });
    expect(await socket.next()).toEqual({
      type: "results",
      results: events.map((e) => ({ eventId: e.eventId, status: "accepted" })),
      serverTime: env.now(),
    });
    expect(env.count("visits")).toBe(1);

    await socket.send({ type: "events", batch });
    expect(await socket.next()).toMatchObject({
      results: events.map((e) => ({ eventId: e.eventId, status: "duplicate" })),
    });
    await socket.send({ type: "ping" });
    expect(await socket.next()).toEqual({ type: "pong" });
    expect(env.count("visits")).toBe(1);
  });

  test("invalid events are rejected one by one, like over HTTP", async () => {
    const env = setup();
    const { key } = await device(env);
    const socket = listen(env)(DEVICE_LIVE_PATH);
    await socket.send(auth(key));
    await socket.next();
    await socket.send({
      type: "events",
      batch: { installationId: key.installationId, sentAt: env.now(), events: [{ eventId: "x" }] },
    });
    expect(await socket.next()).toMatchObject({
      results: [{ eventId: "x", status: "rejected", code: "invalid_event" }],
    });
  });

  const rejections: [
    string,
    (key: { apiKey: string; installationId: string }) => unknown,
    number,
  ][] = [
    ["an unknown key", (k) => ({ ...auth(k), apiKey: `hb_aaaaaaaaaa_${"A".repeat(43)}` }), 4401],
    ["a missing key", (k) => ({ ...auth(k), apiKey: "" }), 4401],
    [
      "another installation's id",
      (k) => ({ ...auth(k), installationId: "other-installation" }),
      4409,
    ],
    [
      "events before auth",
      (k) => ({
        type: "events",
        batch: { installationId: k.installationId, sentAt: 0, events: [] },
      }),
      4401,
    ],
    ["a message outside the schema", () => ({ type: "auth", apiKey: 1 }), 4400],
  ];
  for (const [name, message, code] of rejections) {
    test(`closes on ${name}`, async () => {
      const env = setup();
      const { key } = await device(env);
      const socket = listen(env)(DEVICE_LIVE_PATH);
      await socket.send(message(key));
      expect((await socket.closed).code).toBe(code);
      expect(env.count("visits")).toBe(0);
    });
  }

  test("a revoked key closes the socket at its next message", async () => {
    const env = setup();
    const { key } = await device(env);
    const socket = listen(env)(DEVICE_LIVE_PATH);
    await socket.send(auth(key));
    await socket.next();
    env.db.run("UPDATE api_keys SET revoked_at = ?", [env.now()]);
    await socket.send({ type: "ping" });
    expect((await socket.closed).code).toBe(LIVE_CLOSE.unauthorized);
  });

  test("batches share the key's HTTP rate limit", async () => {
    const env = setup({ env: { INGEST_RATE_PER_MINUTE: "1" } });
    const { key } = await device(env);
    const socket = listen(env)(DEVICE_LIVE_PATH);
    await socket.send(auth(key));
    await socket.next();
    const batch = { installationId: key.installationId, sentAt: env.now(), events: [] };
    for (let i = 0; i < 9; i++) {
      await socket.send({ type: "events", batch });
      await socket.next();
    }
    expect((await env.send(key, [])).status).toBe(200);
    await socket.send({ type: "events", batch });
    expect((await socket.closed).code).toBe(LIVE_CLOSE.rateLimited);
  });
});

describe("web socket", () => {
  test("is refused without a session or from another origin", async () => {
    const env = setup();
    const { user } = await device(env);
    const s = env.session(user.id);
    const connect = listen(env);
    expect(await connect(WEB_LIVE_PATH, { origin: ORIGIN }).opened).toBe(false);
    expect(
      await connect(WEB_LIVE_PATH, { cookie: `${SESSION_COOKIE}=bogus`, origin: ORIGIN }).opened,
    ).toBe(false);
    expect(
      await connect(WEB_LIVE_PATH, { ...webHeaders(s.token), origin: "https://evil.test" }).opened,
    ).toBe(false);
    expect(await connect(WEB_LIVE_PATH, webHeaders(s.token)).opened).toBe(true);
  });

  test("marks aggregates stale after ingest commits, never another user's", async () => {
    const env = setup();
    const alice = await device(env);
    const bob = env.user("bob");
    const connect = listen(env);
    const aliceWeb = connect(WEB_LIVE_PATH, webHeaders(env.session(alice.user.id).token));
    const bobWeb = connect(WEB_LIVE_PATH, webHeaders(env.session(bob.user.id).token));
    expect(await aliceWeb.opened).toBe(true);
    expect(await bobWeb.opened).toBe(true);

    const deviceSocket = connect(DEVICE_LIVE_PATH);
    await deviceSocket.send(auth(alice.key));
    await deviceSocket.next();
    await deviceSocket.send({
      type: "events",
      batch: {
        installationId: alice.key.installationId,
        sentAt: env.now(),
        events: [ev.sessionStart("s1", T0), ev.interval(T0, T0 + 1000, "active")],
      },
    });
    const message = await aliceWeb.next();
    expect(message).toMatchObject({ type: "stale" });
    const kinds = message && typeof message === "object" ? Reflect.get(message, "kinds") : null;
    expect(Array.isArray(kinds) ? [...kinds].sort() : kinds).toEqual([
      "activity",
      "tabs",
      "visits",
    ]);

    // Over HTTP too; without a watch no rows are pushed, and duplicates push nothing.
    await env.send(alice.key, [ev.visit("v1", T0, "https://a.com/")]);
    expect(await aliceWeb.next()).toEqual({ type: "stale", kinds: ["visits", "tabs"] });
    await env.send(alice.key, [ev.sessionStart("s1", T0)]);
    await Bun.sleep(50);
    expect(aliceWeb.messages).toEqual([]);
    expect(bobWeb.messages).toEqual([]);
  });

  const list = {
    id: "list-1",
    q: "site:a.com",
    tz: "UTC",
    sort: "time",
    dir: "desc",
    group: "none",
  } as const;

  async function watching(env: TestEnv, watch: Record<string, unknown>) {
    const alice = await device(env);
    const web = listen(env)(WEB_LIVE_PATH, webHeaders(env.session(alice.user.id).token));
    await web.send({ type: "watch", lists: [], visitId: null, tabs: false, ...watch });
    // The watch and the next HTTP request travel on different connections.
    await Bun.sleep(50);
    return { ...alice, web };
  }

  const visitId = (env: TestEnv, url: string) =>
    env.db
      .query<{ id: number }, [string]>(
        "SELECT v.id FROM visits v JOIN urls u ON u.id = v.url_id WHERE u.url = ?",
      )
      .get(url)?.id;

  test("pushes changed rows of a watched list, and drops those it doesn't show", async () => {
    const env = setup();
    const { key, web } = await watching(env, { lists: [list] });
    await env.send(key, [
      ev.sessionStart("s1", T0),
      ev.visit("va", T0, "https://a.com/"),
      ev.visit("vb", T0 + 1, "https://b.com/"),
    ]);
    expect(await web.next()).toMatchObject({ type: "stale" });
    const a = visitId(env, "https://a.com/");
    expect(await web.next()).toMatchObject({
      type: "rows",
      list: "list-1",
      upserted: [{ id: a, url: "https://a.com/", order: [T0, a] }],
      dropped: [visitId(env, "https://b.com/")],
    });
  });

  test("pushes the ids of deleted visits to every session of the user", async () => {
    const env = setup();
    const { key, user, web } = await watching(env, { lists: [list] });
    await env.send(key, [ev.sessionStart("s1", T0), ev.visit("va", T0, "https://a.com/")]);
    await web.next();
    await web.next();
    const id = visitId(env, "https://a.com/");
    await env.session(user.id).send("DELETE", "/api/v1/visits", { ids: [id] });
    expect(await web.next()).toEqual({ type: "stale", kinds: ["visits"] });
    expect(await web.next()).toEqual({ type: "removed", ids: [id] });
  });

  test("a purge pushes the ids of every deleted visit", async () => {
    const env = setup();
    const { key, user, web } = await watching(env, {});
    await env.send(key, [ev.sessionStart("s1", T0), ev.visit("va", T0, "https://a.com/")]);
    await web.next();
    const id = visitId(env, "https://a.com/");
    const res = await env.session(user.id).send("POST", "/api/v1/data/purge", { scope: "all" });
    expect(res.status).toBe(200);
    expect(await web.next()).toEqual({ type: "stale", kinds: ["visits", "activity"] });
    expect(await web.next()).toEqual({ type: "removed", ids: [id] });
  });

  test("pushes the watched visit's detail and the open tabs", async () => {
    const env = setup();
    const alice = await device(env);
    await env.send(alice.key, [ev.sessionStart("s1", T0), ev.visit("va", T0, "https://a.com/")]);
    const id = visitId(env, "https://a.com/");
    const web = listen(env)(WEB_LIVE_PATH, webHeaders(env.session(alice.user.id).token));
    await web.send({ type: "watch", lists: [], visitId: id, tabs: true });
    await Bun.sleep(50);
    await env.send(alice.key, [ev.title("va", T0 + 10, "Renamed")]);
    expect(await web.next()).toMatchObject({ type: "stale" });
    expect(await web.next()).toMatchObject({
      type: "visit",
      detail: { visit: { id, title: "Renamed" } },
    });
    expect(await web.next()).toMatchObject({
      type: "tabs",
      tabs: { tracked: [{ windows: [{ tabs: [{ visitId: id, title: "Renamed" }] }] }] },
    });
  });

  test("a message outside the schema closes the socket", async () => {
    const env = setup();
    const { user } = await device(env);
    const web = listen(env)(WEB_LIVE_PATH, webHeaders(env.session(user.id).token));
    await web.send({ type: "watch", lists: "everything" });
    expect((await web.closed).code).toBe(LIVE_CLOSE.badMessage);
  });

  test("an ended session is closed instead of notified", async () => {
    const env = setup();
    const { user, key } = await device(env);
    const s = env.session(user.id);
    const web = listen(env)(WEB_LIVE_PATH, webHeaders(s.token));
    expect(await web.opened).toBe(true);
    env.db.run("DELETE FROM sessions");
    await env.send(key, [ev.sessionStart("s1", T0)]);
    expect((await web.closed).code).toBe(LIVE_CLOSE.unauthorized);
    expect(web.messages).toEqual([]);
  });
});
