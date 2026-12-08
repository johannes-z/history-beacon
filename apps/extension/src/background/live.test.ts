import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { LIVE_CLOSE } from "@hb/shared/live";
import type { TelemetryEvent } from "@hb/shared/telemetry";
import { commit, countByStatus, pendingBatch } from "../store/db.ts";
import { getSettings, getStatus, updateSettings } from "../store/settings.ts";
import { fakeServer, installChrome, resetDb } from "../testing/fakes.ts";
import { createLiveTransport, type SocketFactory, type SocketHandlers } from "./live.ts";
import { flush } from "./sync.ts";

const TIMING = { keepaliveMs: 30, ackTimeoutMs: 80, minBackoffMs: 5, maxBackoffMs: 20 };

type FakeSocket = {
  url: string;
  handlers: SocketHandlers;
  sent: unknown[];
  closedWith: number | null;
};

/** Sockets the test drives by hand: the server side of each one is the test itself. */
function fakeSockets() {
  const sockets: FakeSocket[] = [];
  const connect: SocketFactory = (url, handlers) => {
    const socket: FakeSocket = { url, handlers, sent: [], closedWith: null };
    sockets.push(socket);
    return {
      send: (data) => socket.sent.push(JSON.parse(data)),
      close: (code) => {
        socket.closedWith = code ?? 1000;
      },
    };
  };
  const reply = (socket: FakeSocket | undefined, message: unknown) =>
    socket?.handlers.message(JSON.stringify(message));
  return { sockets, connect, reply };
}

async function until<T>(
  probe: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  ms = 2000,
): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await Bun.sleep(2);
  }
  throw new Error("condition not reached");
}

const gap = (id: string): TelemetryEvent => ({
  type: "gap",
  eventId: id,
  start: Date.now() - 1000,
  end: Date.now(),
  cause: "sleep",
});
const typeOf = (m: unknown) => (m && typeof m === "object" ? Reflect.get(m, "type") : null);
const sentEventIds = (socket: FakeSocket) =>
  socket.sent.flatMap((m) => {
    if (typeOf(m) !== "events" || !m || typeof m !== "object") return [];
    const batch: unknown = Reflect.get(m, "batch");
    const events: unknown = batch && typeof batch === "object" ? Reflect.get(batch, "events") : [];
    return Array.isArray(events)
      ? events.map((e: unknown) => Reflect.get(Object(e), "eventId"))
      : [];
  });
const accepted = (ids: string[], status = "accepted") => ({
  type: "results",
  results: ids.map((eventId) => ({ eventId, status })),
  serverTime: Date.now(),
});

let transports: ReturnType<typeof createLiveTransport>[] = [];
function transport(connect: SocketFactory) {
  const t = createLiveTransport(connect, TIMING);
  transports.push(t);
  return t;
}

/** Connects and completes the auth handshake. */
async function openLive() {
  const fake = fakeSockets();
  const live = transport(fake.connect);
  await live.ensure(true);
  const socket = await until(() => fake.sockets[0]);
  socket.handlers.open();
  fake.reply(socket, { type: "ready", serverTime: Date.now() });
  await until(() => live.isLive());
  return { ...fake, live, socket };
}

beforeEach(async () => {
  installChrome({});
  await resetDb();
  await updateSettings({ serverUrl: "https://hb.example", apiKey: "hb_k" });
});
afterEach(async () => {
  for (const t of transports) await t.ensure(false);
  transports = [];
});

describe("live transport", () => {
  test("authenticates in the first message, never in the URL", async () => {
    const fake = fakeSockets();
    const live = transport(fake.connect);
    await live.ensure(true);
    const socket = await until(() => fake.sockets[0]);
    expect(socket.url).toBe("wss://hb.example/api/v1/ingest/live");
    socket.handlers.open();
    expect(socket.sent).toEqual([
      { type: "auth", apiKey: "hb_k", installationId: (await getSettings()).installationId },
    ]);
    expect(live.isLive()).toBe(false);
  });

  test("open → send → ack removes the events from the queue", async () => {
    await commit(null, [gap("a"), gap("b")], Date.now());
    const { live, socket, reply } = await openLive();
    await until(() => sentEventIds(socket).length === 2);
    expect(await countByStatus("pending")).toBe(2);
    reply(socket, accepted(["a", "b"]));
    await until(async () => (await countByStatus("pending")) === 0);
    await until(async () => (await getStatus()).lastSuccessAt !== null);
    expect(await getStatus()).toMatchObject({ connection: "connected", lastError: null });

    // A newly queued event goes out at once, without waiting for an interval.
    await commit(null, [gap("c")], Date.now());
    await live.pump();
    expect(sentEventIds(socket)).toEqual(["a", "b", "c"]);
  });

  test("events queued while a batch awaits its ack follow right after it", async () => {
    await commit(null, [gap("a")], Date.now());
    const { live, socket, reply } = await openLive();
    await until(() => sentEventIds(socket).length === 1);
    await commit(null, [gap("b")], Date.now());
    await live.pump();
    expect(sentEventIds(socket)).toEqual(["a"]);
    reply(socket, accepted(["a"]));
    await until(() => sentEventIds(socket).length === 2);
    expect(sentEventIds(socket)).toEqual(["a", "b"]);
  });

  test("only deferred results don't resend in a loop", async () => {
    await commit(null, [gap("a")], Date.now());
    const { socket, reply } = await openLive();
    await until(() => sentEventIds(socket).length === 1);
    reply(socket, accepted(["a"], "deferred"));
    await Bun.sleep(30);
    expect(sentEventIds(socket)).toEqual(["a"]);
    expect(await countByStatus("pending")).toBe(1);
  });

  test("keeps the worker alive with pings while open", async () => {
    const { socket } = await openLive();
    await until(() => socket.sent.filter((m) => typeOf(m) === "ping").length >= 2);
  });

  test("a closed socket leaves unacknowledged events to the interval upload, then reconnects", async () => {
    await commit(null, [gap("a")], Date.now());
    const { live, sockets, socket } = await openLive();
    await until(() => sentEventIds(socket).length === 1);
    socket.handlers.close(1006, "");
    expect(live.isLive()).toBe(false);
    expect((await pendingBatch(10)).map((i) => i.eventId)).toEqual(["a"]);

    const server = fakeServer((req) =>
      req.url.pathname === "/api/v1/ingest/events"
        ? { status: 200, json: { ...accepted(["a"]), type: undefined } }
        : { status: 304 },
    );
    try {
      await flush({ manual: false });
    } finally {
      server.restore();
    }
    expect(await countByStatus("pending")).toBe(0);

    const second = await until(() => sockets[1]);
    second.handlers.open();
    expect(typeOf(second.sent[0])).toBe("auth");
  });

  test("a missing ack drops the socket and reconnects", async () => {
    await commit(null, [gap("a")], Date.now());
    const { sockets, socket } = await openLive();
    await until(() => socket.closedWith !== null, 1000);
    expect(await countByStatus("pending")).toBe(1);
    await until(() => sockets.length === 2);
  });

  test("a rejected key disconnects like HTTP 401 and stops reconnecting", async () => {
    const { live, sockets, socket } = await openLive();
    socket.handlers.close(LIVE_CLOSE.unauthorized, "invalid_key");
    await until(async () => (await getStatus()).connection === "disconnected");
    await Bun.sleep(40);
    expect(sockets.length).toBe(1);
    await live.ensure(true);
    expect(sockets.length).toBe(1);
  });

  test("a message outside the protocol drops the socket", async () => {
    const { live, socket } = await openLive();
    socket.handlers.message("not json");
    expect(socket.closedWith).toBe(4000);
    expect(live.isLive()).toBe(false);
  });

  test("pausing closes the socket; nothing connects without a key", async () => {
    const { live, socket } = await openLive();
    await live.ensure(false);
    expect(socket.closedWith).toBe(1000);
    expect(live.isLive()).toBe(false);

    await updateSettings({ apiKey: null });
    const fake = fakeSockets();
    await transport(fake.connect).ensure(true);
    expect(fake.sockets).toEqual([]);
  });
});
