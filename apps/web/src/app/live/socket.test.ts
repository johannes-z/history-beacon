import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { WebClientMessage, WebServerMessage } from "@hb/shared/live";
import { FakeWebSocket, installFakeWebSocket } from "../../testing/webSocket.ts";
import { connectLive, type LiveStatus } from "./socket.ts";

const OPTS = { url: "wss://hist.test/api/v1/live", minBackoffMs: 1, maxBackoffMs: 2 };

let restore: () => void;
beforeEach(() => {
  restore = installFakeWebSocket();
});
afterEach(() => restore());

function recorder() {
  const log = {
    opens: [] as boolean[],
    messages: [] as WebServerMessage[],
    statuses: [] as LiveStatus[],
  };
  const handlers = {
    open: (reconnected: boolean) => log.opens.push(reconnected),
    message: (m: WebServerMessage) => log.messages.push(m),
    status: (s: LiveStatus) => log.statuses.push(s),
  };
  return { log, handlers };
}

describe("live socket", () => {
  test("passes valid messages on, closes on anything else, and reports a reconnect", async () => {
    const { log, handlers } = recorder();
    const live = connectLive(handlers, OPTS);
    try {
      const first = FakeWebSocket.instances[0];
      expect(first?.url).toBe(OPTS.url);
      first?.accept();
      first?.receive({ type: "removed", ids: [1] });
      expect(log.messages).toEqual([{ type: "removed", ids: [1] }]);

      first?.receive({ type: "changed", kinds: ["visits"] });
      expect(first?.closedWith).toBe(4000);
      await Bun.sleep(20);
      FakeWebSocket.instances[1]?.accept();
      expect(log.opens).toEqual([false, true]);
      expect(log.statuses).toEqual(["open", "down", "open"]);
    } finally {
      live.stop();
    }
    const count = FakeWebSocket.instances.length;
    await Bun.sleep(20);
    expect(FakeWebSocket.instances.length).toBe(count);
  });

  test("sends only while open", () => {
    const live = connectLive(recorder().handlers, OPTS);
    const watch: WebClientMessage = { type: "watch", lists: [], visitId: null, tabs: true };
    expect(live.send(watch)).toBe(false);
    FakeWebSocket.instances[0]?.accept();
    expect(live.send(watch)).toBe(true);
    expect(FakeWebSocket.instances[0]?.sent).toEqual([JSON.stringify(watch)]);
    live.stop();
  });

  test("a failed first connection is reported as down", () => {
    const { log, handlers } = recorder();
    const live = connectLive(handlers, OPTS);
    FakeWebSocket.instances[0]?.close(1006);
    expect(log.statuses).toEqual(["down"]);
    live.stop();
  });

  test("stopping during the handshake closes the socket once it opens", () => {
    const live = connectLive(recorder().handlers, OPTS);
    live.stop();
    const socket = FakeWebSocket.instances[0];
    expect(socket?.closedWith).toBeNull();
    socket?.accept();
    expect(socket?.closedWith).toBe(1000);
    expect(FakeWebSocket.instances.length).toBe(1);
  });
});
