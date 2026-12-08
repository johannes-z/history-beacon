import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { DEFAULT_DISPLAY } from "@hb/shared/preferences";
import type { TelemetryEvent } from "@hb/shared/telemetry";
import { DEFAULT_PRIVACY_RULES, type PrivacyRules } from "@hb/shared/url";
import { commit, countByStatus, failedItems, pendingBatch } from "../store/db.ts";
import {
  getServerConfig,
  getSettings,
  getStatus,
  updateSettings,
  updateStatus,
  type Settings,
} from "../store/settings.ts";
import {
  fakeServer,
  installChrome,
  resetDb,
  type RecordedRequest,
  type Reply,
} from "../testing/fakes.ts";
import { flush, refreshConfig, reportProfile } from "./sync.ts";

const T0 = Date.UTC(2026, 5, 1, 8, 0);
const HOUR = 3_600_000;

const Batch = Type.Object({
  installationId: Type.String(),
  events: Type.Array(Type.Object({ eventId: Type.String() })),
});
const idsOf = (req: RecordedRequest) =>
  Value.Check(Batch, req.body) ? req.body.events.map((e) => e.eventId) : [];

const gap = (id: string): TelemetryEvent => ({
  type: "gap",
  eventId: id,
  start: T0,
  end: T0 + 1000,
  cause: "sleep",
});
type Status = "accepted" | "duplicate" | "rejected" | "deferred";
const results = (ids: string[], statusOf: (id: string) => Status = () => "accepted"): Reply => ({
  status: 200,
  json: {
    results: ids.map((eventId) => ({ eventId, status: statusOf(eventId), code: "c" })),
    serverTime: T0,
  },
});

const config = (rules: PrivacyRules = DEFAULT_PRIVACY_RULES, etag = '"v1"'): Reply => ({
  status: 200,
  json: { rules, display: DEFAULT_DISPLAY, publicUrl: "https://hb.example" },
  headers: { etag },
});

let server: ReturnType<typeof fakeServer> | null = null;

/** The server answers config requests itself; `onEvents` decides each POST /ingest/events. */
function serve(onEvents: (ids: string[]) => Reply | Promise<Reply>) {
  server = fakeServer((req) => {
    if (req.url.pathname === "/api/v1/ingest/config") return config();
    if (req.url.pathname === "/api/v1/ingest/events") return onEvents(idsOf(req));
    return { status: 404 };
  });
  return server;
}
const posts = () =>
  (server?.requests ?? []).filter((r) => r.url.pathname === "/api/v1/ingest/events").map(idsOf);

async function configure(patch: Partial<Settings> = {}) {
  await updateSettings({ serverUrl: "https://hb.example", apiKey: "hb_k", ...patch });
}

beforeEach(async () => {
  installChrome({});
  await resetDb();
  setSystemTime(T0);
});
afterEach(() => {
  server?.restore();
  server = null;
  setSystemTime();
});

describe("per-event results", () => {
  test("accepted and duplicate are removed, rejected is kept as failed, deferred stays pending", async () => {
    await configure();
    await commit(null, ["a", "b", "c", "d"].map(gap), T0);
    const status: Record<string, Status> = { a: "accepted", b: "duplicate", c: "rejected" };
    serve((ids) => results(ids, (id) => status[id] ?? "deferred"));
    await flush({ manual: false });
    expect(posts()).toEqual([["a", "b", "c", "d"], ["d"]]);
    expect((await pendingBatch(10)).map((i) => i.eventId)).toEqual(["d"]);
    expect((await failedItems()).map((i) => i.eventId)).toEqual(["c"]);
    expect(await getStatus()).toMatchObject({
      connection: "connected",
      lastSuccessAt: T0,
      lastError: null,
      nextAttemptAt: null,
    });
  });

  test("a deferred event becomes failed once older than the configured age", async () => {
    await configure({ deferredMaxAgeHours: 1 });
    await commit(null, [gap("a")], T0);
    serve((ids) => results(ids, () => "deferred"));
    await flush({ manual: false });
    expect(await countByStatus("pending")).toBe(1);
    setSystemTime(T0 + 2 * HOUR);
    await flush({ manual: false });
    expect(await countByStatus("pending")).toBe(0);
    expect(await failedItems()).toMatchObject([{ eventId: "a", attempts: 2 }]);
  });

  test("batches go out in queue order, and an event left behind goes first next time", async () => {
    await configure({ batchSize: 2 });
    await commit(null, ["e1", "e2", "e3", "e4", "e5"].map(gap), T0);
    let deferredOnce = false;
    serve((ids) =>
      results(ids, (id) => {
        if (id !== "e2" || deferredOnce) return "accepted";
        deferredOnce = true;
        return "deferred";
      }),
    );
    await flush({ manual: false });
    expect(posts()).toEqual([
      ["e1", "e2"],
      ["e2", "e3"],
      ["e4", "e5"],
    ]);
    expect(await countByStatus("pending")).toBe(0);
  });

  test("the batch carries the installation id", async () => {
    await configure();
    await commit(null, [gap("a")], T0);
    const s = serve((ids) => results(ids));
    await flush({ manual: false });
    const body = s.requests.find((r) => r.method === "POST")?.body;
    expect(body).toMatchObject({
      installationId: (await getSettings()).installationId,
      sentAt: T0,
    });
  });
});

describe("batch-level failures", () => {
  for (const status of [401, 403]) {
    test(`${status} disconnects and stops sending while events keep queueing`, async () => {
      await configure();
      await commit(null, [gap("a")], T0);
      server = fakeServer(() => ({ status, json: { code: "revoked" } }));
      await flush({ manual: false });
      expect(await getStatus()).toMatchObject({
        connection: "disconnected",
        lastError: "revoked",
        nextAttemptAt: null,
      });
      const sentBefore = server.requests.length;
      await commit(null, [gap("b")], T0);
      await flush({ manual: true });
      expect(server.requests.length).toBe(sentBefore);
      expect(await countByStatus("pending")).toBe(2);
    });
  }

  test("413 halves the batch size, persists it and delivers everything", async () => {
    await configure({ batchSize: 8 });
    await commit(null, ["1", "2", "3", "4", "5", "6", "7", "8"].map(gap), T0);
    serve((ids) => (ids.length > 2 ? { status: 413 } : results(ids)));
    await flush({ manual: false });
    expect(posts().map((ids) => ids.length)).toEqual([8, 4, 2, 2, 2, 2]);
    expect(posts().slice(2).flat()).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
    expect((await getSettings()).batchSize).toBe(2);
    expect(await countByStatus("pending")).toBe(0);
  });

  test("413 for a single event backs off instead of looping", async () => {
    await configure({ batchSize: 1 });
    await commit(null, [gap("a")], T0);
    serve(() => ({ status: 413 }));
    await flush({ manual: false });
    expect(posts().length).toBe(1);
    expect(await getStatus()).toMatchObject({ connection: "error", lastError: "HTTP 413" });
  });

  test("429 waits for Retry-After; manual sync ignores the wait", async () => {
    await configure();
    await commit(null, [gap("a")], T0);
    let limited = true;
    serve((ids) => (limited ? { status: 429, headers: { "retry-after": "120" } } : results(ids)));
    await flush({ manual: false });
    expect(await getStatus()).toMatchObject({ connection: "error", nextAttemptAt: T0 + 120_000 });
    limited = false;
    setSystemTime(T0 + 119_000);
    await flush({ manual: false });
    expect(posts().length).toBe(1);
    await flush({ manual: true });
    expect(posts().length).toBe(2);
    expect(await getStatus()).toMatchObject({ connection: "connected", nextAttemptAt: null });
  });

  test("a non-manual sync resumes once nextAttemptAt has passed", async () => {
    await configure();
    await updateStatus({ connection: "error", backoffMs: 60_000, nextAttemptAt: T0 + 1000 });
    await commit(null, [gap("a")], T0);
    serve((ids) => results(ids));
    await flush({ manual: false });
    expect(posts().length).toBe(0);
    setSystemTime(T0 + 1000);
    await flush({ manual: false });
    expect(posts()).toEqual([["a"]]);
    expect(await getStatus()).toMatchObject({ backoffMs: 0, nextAttemptAt: null });
  });

  test("5xx backs off exponentially from 30 s to 1 h with full jitter", async () => {
    await configure();
    await commit(null, [gap("a")], T0);
    serve(() => ({ status: 503 }));
    const random = spyOn(Math, "random").mockReturnValue(1);
    try {
      const backoffs: number[] = [];
      for (let i = 0; i < 9; i++) {
        await flush({ manual: true });
        const status = await getStatus();
        expect(status.nextAttemptAt).toBe(T0 + status.backoffMs);
        backoffs.push(status.backoffMs / 1000);
      }
      expect(backoffs).toEqual([30, 60, 120, 240, 480, 960, 1920, 3600, 3600]);
      random.mockReturnValue(0.25);
      await flush({ manual: true });
      expect((await getStatus()).nextAttemptAt).toBe(T0 + 900_000);
      // A zero draw still waits a second, so a failing server isn't hammered.
      random.mockReturnValue(0);
      await flush({ manual: true });
      expect((await getStatus()).nextAttemptAt).toBe(T0 + 1000);
    } finally {
      random.mockRestore();
    }
  });

  test("a network error backs off like a server error and keeps the queue", async () => {
    await configure();
    await commit(null, [gap("a")], T0);
    server = fakeServer(() => {
      throw new TypeError("Failed to fetch");
    });
    await flush({ manual: false });
    const status = await getStatus();
    expect(status).toMatchObject({
      connection: "error",
      lastError: "Failed to fetch",
      backoffMs: 30_000,
    });
    expect(status.nextAttemptAt).toBeGreaterThanOrEqual(T0 + 1000);
    expect(status.nextAttemptAt).toBeLessThanOrEqual(T0 + 30_000);
    expect(await countByStatus("pending")).toBe(1);
  });
});

describe("preconditions and housekeeping", () => {
  test("nothing is sent without a server and key", async () => {
    await commit(null, [gap("a")], T0);
    const s = serve((ids) => results(ids));
    expect(await flush({ manual: true })).toEqual({ sent: 0, configChanged: false });
    expect(s.requests).toEqual([]);
  });

  test("events older than the queue retention become failed instead of being sent", async () => {
    await configure({ maxQueueAgeDays: 1 });
    await commit(null, [gap("old")], T0);
    setSystemTime(T0 + 2 * 24 * HOUR);
    serve((ids) => results(ids));
    await flush({ manual: false });
    expect(posts()).toEqual([]);
    expect(await failedItems()).toMatchObject([{ eventId: "old", lastError: "expired" }]);
  });
});

describe("server config", () => {
  test("is requested with the stored ETag; only a change of rules reports configChanged", async () => {
    await configure();
    const settings = await getSettings();
    const replies: Reply[] = [
      config(),
      { status: 304 },
      config(DEFAULT_PRIVACY_RULES, '"v2"'),
      config({ ...DEFAULT_PRIVACY_RULES, exclusions: [{ kind: "host", value: "x.com" }] }, '"v3"'),
    ];
    server = fakeServer(() => replies.shift() ?? { status: 500 });
    expect(await refreshConfig(settings)).toBe(true);
    expect(await getServerConfig()).toMatchObject({
      etag: '"v1"',
      publicUrl: "https://hb.example",
    });
    expect(await refreshConfig(settings)).toBe(false);
    expect(await refreshConfig(settings)).toBe(false);
    expect(await refreshConfig(settings)).toBe(true);
    expect(server.requests.map((r) => r.headers.get("if-none-match"))).toEqual([
      null,
      '"v1"',
      '"v1"',
      '"v2"',
    ]);
  });

  test("display values this build doesn't know never fail the config: rules apply and events sync", async () => {
    await configure();
    await commit(null, [gap("a")], T0);
    const rules = {
      ...DEFAULT_PRIVACY_RULES,
      exclusions: [{ kind: "host" as const, value: "x.com" }],
    };
    server = fakeServer((req) => {
      if (req.url.pathname === "/api/v1/ingest/config")
        return {
          status: 200,
          json: {
            rules,
            display: {
              ...DEFAULT_DISPLAY,
              language: "de",
              dateStyle: "ymd-dot-from-a-newer-server",
              numberFormat: "thin-space-comma",
              futureField: true,
            },
            publicUrl: "https://hb.example",
          },
        };
      if (req.url.pathname === "/api/v1/ingest/events") return results(idsOf(req));
      return { status: 404 };
    });
    expect(await flush({ manual: false })).toEqual({ sent: 1, configChanged: true });
    expect(posts()).toEqual([["a"]]);
    expect(await getServerConfig()).toMatchObject({
      rules,
      display: { ...DEFAULT_DISPLAY, language: "de", dateStyle: "region", numberFormat: "region" },
    });
    expect(await getStatus()).toMatchObject({ connection: "connected", lastError: null });
  });

  test("flush reports a rules change from the config refresh", async () => {
    await configure();
    serve((ids) => results(ids));
    expect(await flush({ manual: false })).toEqual({ sent: 0, configChanged: true });
    expect(await flush({ manual: false })).toEqual({ sent: 0, configChanged: false });
  });
});

describe("profile report", () => {
  test("sends detected names and one-time overrides, then shows the server's names", async () => {
    installChrome({ runtime: { getPlatformInfo: async () => ({ os: "linux", arch: "x86-64" }) } });
    await configure({ deviceNameOverride: "Work laptop", syncIntervalSec: 60 });
    server = fakeServer(() => ({
      status: 200,
      json: {
        device: { id: 1, name: "Work laptop" },
        profile: { id: 2, name: "Default" },
        serverTime: T0,
      },
    }));
    await reportProfile(false);
    expect(server.requests[0]?.method).toBe("PUT");
    expect(server.requests[0]?.url.pathname).toBe("/api/v1/ingest/profile");
    expect(server.requests[0]?.body).toMatchObject({
      detectedProfileName: "Default",
      platform: "linux",
      deviceName: "Work laptop",
      syncIntervalMs: 60_000,
      trackingEnabled: false,
    });
    expect(await getStatus()).toMatchObject({ deviceName: "Work laptop", profileName: "Default" });
    expect((await getSettings()).deviceNameOverride).toBeNull();
  });
});
