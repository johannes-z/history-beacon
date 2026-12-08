import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { HttpError } from "../../api.ts";
import type { WorkerRequest, WorkerResponse } from "../../messages.ts";
import {
  DEFAULT_STATUS,
  getSettings,
  getStatus,
  updateSettings,
  updateStatus,
} from "../../store/settings.ts";
import {
  fakeServer,
  installChrome,
  type FakeStorageArea,
  type Reply,
} from "../../testing/fakes.ts";
import { disconnect, join, joinDevices, parseServerUrl, requestHostAccess } from "./join.ts";

const ORIGIN = "https://hb.example";
const CODE = "7KQ2M-9XD4H-TRB8W-NZP3F-6CJ1E";

let storage: FakeStorageArea;
let messages: WorkerRequest[];
let permissionRequests: unknown[];
let server: ReturnType<typeof fakeServer> | null = null;

beforeEach(() => {
  messages = [];
  permissionRequests = [];
  storage = installChrome({
    runtime: {
      getPlatformInfo: async () => ({ os: "win", arch: "x86-64" }),
      sendMessage: async (msg: WorkerRequest): Promise<WorkerResponse> => {
        messages.push(msg);
        return {
          ok: true,
          status: {
            ...DEFAULT_STATUS,
            trackingEnabled: true,
            pauseReason: null,
            pending: 0,
            failed: 0,
            queueBytesEstimate: 0,
            today: { visits: 0, activeMs: 0 },
            serverUrl: null,
            live: false,
          },
        };
      },
    },
    permissions: {
      request: async (p: unknown) => {
        permissionRequests.push(p);
        return true;
      },
    },
  }).storage.local;
});
afterEach(() => {
  server?.restore();
  server = null;
});

function serve(reply: Reply) {
  server = fakeServer(() => reply);
  return server;
}

test.each([
  ["hb.example", "https://hb.example"],
  ["  https://hb.example:8443/some/path  ", "https://hb.example:8443"],
  ["http://localhost:3000", "http://localhost:3000"],
  ["http://127.0.0.1:3000/", "http://127.0.0.1:3000"],
  ["http://[::1]:3000", "http://[::1]:3000"],
  ["http://hb.example", null],
  ["ftp://hb.example", null],
  ["https://", null],
])("parseServerUrl(%p) = %p", (input, expected) => {
  expect(parseServerUrl(input)).toBe(expected);
});

test("host access is requested for the server origin only", async () => {
  expect(await requestHostAccess(ORIGIN)).toBe(true);
  expect(permissionRequests).toEqual([{ origins: [`${ORIGIN}/*`] }]);
});

describe("joining", () => {
  test("lists the account's devices with the trimmed sync code and no key", async () => {
    const s = serve({
      status: 200,
      json: { devices: [{ id: 3, name: "Desk PC" }] },
    });
    expect(await joinDevices(ORIGIN, `  ${CODE}\n`)).toEqual([{ id: 3, name: "Desk PC" }]);
    expect(s.requests[0]?.url.href).toBe(`${ORIGIN}/api/v1/ingest/join/devices`);
    expect(s.requests[0]?.body).toEqual({ syncCode: CODE });
    expect(s.requests[0]?.headers.has("authorization")).toBe(false);
  });

  test("a wrong sync code surfaces the server's error code", async () => {
    serve({ status: 401, json: { code: "invalid_sync_code" } });
    const err = await joinDevices(ORIGIN, "nope").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 401, code: "invalid_sync_code" });
  });

  test("joining an existing device stores the key and server, never the sync code", async () => {
    const s = serve({ status: 200, json: { apiKey: "hb_new_key" } });
    const { installationId } = await getSettings();
    await join(ORIGIN, ` ${CODE} `, 3);
    expect(s.requests[0]?.url.href).toBe(`${ORIGIN}/api/v1/ingest/join`);
    expect(s.requests[0]?.body).toMatchObject({
      syncCode: CODE,
      installationId,
      deviceId: 3,
      profile: {
        detectedDeviceName: "Chromium on Windows",
        detectedProfileName: "Default",
      },
    });
    expect(await getSettings()).toMatchObject({
      serverUrl: ORIGIN,
      apiKey: "hb_new_key",
    });
    expect(JSON.stringify([...storage.data.values()])).not.toContain(CODE);
    expect(messages).toEqual([{ type: "connected" }]);
  });

  test("joining as a new device sends no device id", async () => {
    const s = serve({ status: 200, json: { apiKey: "hb_new_key" } });
    await join(ORIGIN, CODE, null);
    expect(s.requests[0]?.body).not.toHaveProperty("deviceId");
  });

  test("a rejected join stores nothing and doesn't notify the worker", async () => {
    serve({ status: 403, json: { code: "invalid_sync_code" } });
    await expect(join(ORIGIN, CODE, null)).rejects.toThrow("HTTP 403 invalid_sync_code");
    expect(await getSettings()).toMatchObject({
      serverUrl: null,
      apiKey: null,
    });
    expect(messages).toEqual([]);
  });
});

test("disconnecting forgets the key and names but keeps the server", async () => {
  await updateSettings({ serverUrl: ORIGIN, apiKey: "hb_k" });
  await updateStatus({
    connection: "connected",
    deviceName: "Desk",
    profileName: "Default",
    nextAttemptAt: 5,
  });
  await disconnect();
  expect(await getSettings()).toMatchObject({
    serverUrl: ORIGIN,
    apiKey: null,
  });
  expect(await getStatus()).toEqual({ ...DEFAULT_STATUS });
  expect(messages).toEqual([{ type: "settingsChanged" }]);
});
