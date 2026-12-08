import { afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { connectLive, createInvalidator } from "./live.ts";

const WINDOW_MS = 60;

function seeded(keys: QueryKey[]) {
  const qc = new QueryClient();
  for (const key of keys) qc.setQueryData(key, 1);
  const invalidated = () =>
    keys.filter((key) => qc.getQueryState(key)?.isInvalidated).map((k) => JSON.stringify(k));
  return { qc, invalidated };
}

describe("invalidation", () => {
  test("a change invalidates the affected query prefixes only", () => {
    const { qc, invalidated } = seeded([
      ["visits", { q: "" }, "desc"],
      ["stats", "summary", { from: 1 }],
      ["timeline", "2026-06-01", "", "UTC"],
      ["tabs", "open"],
      ["settings", "devices"],
      ["settings", "exclusions"],
      ["preferences"],
    ]);
    createInvalidator(qc, WINDOW_MS).add(["visits"]);
    expect(invalidated()).toEqual([
      JSON.stringify(["visits", { q: "" }, "desc"]),
      JSON.stringify(["stats", "summary", { from: 1 }]),
      JSON.stringify(["timeline", "2026-06-01", "", "UTC"]),
      JSON.stringify(["tabs", "open"]),
    ]);

    const devices = seeded([
      ["settings", "devices"],
      ["settings", "exclusions"],
      ["stats", "x"],
    ]);
    createInvalidator(devices.qc, WINDOW_MS).add(["devices"]);
    expect(devices.invalidated()).toEqual([JSON.stringify(["settings", "devices"])]);
  });

  test("a burst refetches at most once per window", async () => {
    const qc = new QueryClient();
    let fetches = 0;
    const observer = new QueryObserver(qc, {
      queryKey: ["tabs", "open"],
      queryFn: async () => ++fetches,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await Bun.sleep(5);
      expect(fetches).toBe(1);
      const invalidator = createInvalidator(qc, WINDOW_MS);
      for (let i = 0; i < 5; i++) invalidator.add(["tabs"]);
      await Bun.sleep(5);
      expect(fetches).toBe(2);
      for (let i = 0; i < 5; i++) invalidator.add(["activity"]);
      await Bun.sleep(5);
      expect(fetches).toBe(2);
      await Bun.sleep(WINDOW_MS);
      expect(fetches).toBe(3);
      invalidator.dispose();
    } finally {
      unsubscribe();
    }
  });
});

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  closedWith: number | null = null;
  readonly CONNECTING = 0;
  readyState = 0;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  /** The server side of the handshake completes. */
  accept() {
    this.readyState = 1;
    this.onopen?.();
  }
  close(code = 1000) {
    this.closedWith = code;
    this.onclose?.();
  }
}

const original = globalThis.WebSocket;
afterEach(() => {
  Object.defineProperty(globalThis, "WebSocket", {
    value: original,
    configurable: true,
    writable: true,
  });
  FakeWebSocket.instances = [];
});

describe("connection", () => {
  test("passes valid notifications on, drops anything else, and refreshes everything after a reconnect", async () => {
    Object.defineProperty(globalThis, "WebSocket", {
      value: FakeWebSocket,
      configurable: true,
      writable: true,
    });
    const changes: (readonly string[])[] = [];
    const stop = connectLive((kinds) => changes.push(kinds), {
      url: "wss://hist.test/api/v1/live",
      minBackoffMs: 1,
      maxBackoffMs: 2,
    });
    try {
      const first = FakeWebSocket.instances[0];
      expect(first?.url).toBe("wss://hist.test/api/v1/live");
      first?.accept();
      first?.onmessage?.({ data: JSON.stringify({ type: "changed", kinds: ["tabs"] }) });
      expect(changes).toEqual([["tabs"]]);

      first?.onmessage?.({ data: JSON.stringify({ type: "changed", kinds: ["secrets"] }) });
      expect(first?.closedWith).toBe(4000);
      await Bun.sleep(20);
      const second = FakeWebSocket.instances[1];
      second?.accept();
      expect(changes).toEqual([["tabs"], ["visits", "activity", "devices", "tabs"]]);
    } finally {
      stop();
    }
    const count = FakeWebSocket.instances.length;
    await Bun.sleep(20);
    expect(FakeWebSocket.instances.length).toBe(count);
  });

  test("unmounting during the handshake closes the socket once it opens", () => {
    Object.defineProperty(globalThis, "WebSocket", {
      value: FakeWebSocket,
      configurable: true,
      writable: true,
    });
    const stop = connectLive(() => undefined, {
      url: "wss://hist.test/api/v1/live",
      minBackoffMs: 1,
      maxBackoffMs: 2,
    });
    stop();
    const socket = FakeWebSocket.instances[0];
    expect(socket?.closedWith).toBeNull();
    socket?.accept();
    expect(socket?.closedWith).toBe(1000);
    expect(FakeWebSocket.instances.length).toBe(1);
  });
});
