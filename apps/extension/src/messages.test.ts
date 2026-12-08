import { expect, test } from "bun:test";
import { ask, type WorkerRequest, type WorkerResponse, type WorkerStatus } from "./messages.ts";
import { DEFAULT_STATUS } from "./store/settings.ts";
import { installChrome } from "./testing/fakes.ts";

const status: WorkerStatus = {
  ...DEFAULT_STATUS,
  trackingEnabled: true,
  pauseReason: null,
  pending: 3,
  failed: 0,
  queueBytesEstimate: 1350,
  today: { visits: 1, activeMs: 1000 },
  serverUrl: null,
  live: false,
};

function worker(answer: WorkerResponse | undefined) {
  const sent: WorkerRequest[] = [];
  installChrome({
    runtime: {
      sendMessage: async (msg: WorkerRequest) => {
        sent.push(msg);
        return answer;
      },
    },
  });
  return sent;
}

test("ask sends the request and returns the worker's status", async () => {
  const sent = worker({ ok: true, status });
  expect(await ask({ type: "syncNow" })).toEqual(status);
  expect(sent).toEqual([{ type: "syncNow" }]);
});

test("ask surfaces the worker's error", async () => {
  worker({ ok: false, error: "queue locked" });
  await expect(ask({ type: "status" })).rejects.toThrow("queue locked");
});

test("ask fails when no worker answers", async () => {
  worker(undefined);
  await expect(ask({ type: "status" })).rejects.toThrow("did not answer");
});
